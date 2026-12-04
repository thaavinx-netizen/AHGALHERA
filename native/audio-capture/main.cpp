// ahg-audio-capture: captura o áudio de um processo (ou de tudo menos um processo) no Windows,
// usando WASAPI "process loopback" (Windows 10 2004+ / Windows 11).
//
// Uso:
//   ahg-audio-capture window <hwnd>   só o áudio do programa dono da janela (e filhos)
//   ahg-audio-capture include <pid>   só o áudio desse processo (e filhos)
//   ahg-audio-capture exclude <pid>   o áudio do PC inteiro, MENOS esse processo (e filhos)
//
// Saída (stdout): PCM 16 bits, 48000 Hz, estéreo, intercalado. Termina quando o stdin fecha.

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#if __has_include(<audioclientactivationparams.h>)
#include <audioclientactivationparams.h>
#else
// MinGW não traz esse header: definições iguais às do Windows SDK.
typedef enum AUDIOCLIENT_ACTIVATION_TYPE {
  AUDIOCLIENT_ACTIVATION_TYPE_DEFAULT = 0,
  AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK = 1
} AUDIOCLIENT_ACTIVATION_TYPE;
typedef enum PROCESS_LOOPBACK_MODE {
  PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE = 0,
  PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE = 1
} PROCESS_LOOPBACK_MODE;
typedef struct AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
  DWORD TargetProcessId;
  PROCESS_LOOPBACK_MODE ProcessLoopbackMode;
} AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS;
typedef struct AUDIOCLIENT_ACTIVATION_PARAMS {
  AUDIOCLIENT_ACTIVATION_TYPE ActivationType;
  union {
    AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS ProcessLoopbackParams;
  };
} AUDIOCLIENT_ACTIVATION_PARAMS;
#define VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK L"VAD\\Process_Loopback"
#endif
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <io.h>
#include <fcntl.h>
#include <vector>

#pragma comment(lib, "mmdevapi.lib")
#pragma comment(lib, "ole32.lib")

class ActivationHandler : public IActivateAudioInterfaceCompletionHandler, public IAgileObject {
  LONG ref_ = 1;

 public:
  HANDLE done = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  HRESULT result = E_FAIL;
  IAudioClient* client = nullptr;

  STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
    if (riid == __uuidof(IUnknown) || riid == __uuidof(IActivateAudioInterfaceCompletionHandler)) {
      *ppv = static_cast<IActivateAudioInterfaceCompletionHandler*>(this);
    } else if (riid == __uuidof(IAgileObject)) {
      *ppv = static_cast<IAgileObject*>(this);
    } else {
      *ppv = nullptr;
      return E_NOINTERFACE;
    }
    AddRef();
    return S_OK;
  }
  STDMETHODIMP_(ULONG) AddRef() override { return InterlockedIncrement(&ref_); }
  STDMETHODIMP_(ULONG) Release() override {
    ULONG r = InterlockedDecrement(&ref_);
    if (r == 0) delete this;
    return r;
  }
  STDMETHODIMP ActivateCompleted(IActivateAudioInterfaceAsyncOperation* op) override {
    HRESULT hrActivate = E_FAIL;
    IUnknown* unk = nullptr;
    HRESULT hr = op->GetActivateResult(&hrActivate, &unk);
    if (SUCCEEDED(hr) && SUCCEEDED(hrActivate) && unk) {
      hr = unk->QueryInterface(__uuidof(IAudioClient), reinterpret_cast<void**>(&client));
      unk->Release();
      result = hr;
    } else {
      result = FAILED(hr) ? hr : hrActivate;
    }
    SetEvent(done);
    return S_OK;
  }
};

static DWORD WINAPI WatchStdin(LPVOID) {
  // Quando o app fecha o pipe (ou morre), encerramos.
  char buf[64];
  DWORD n;
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  while (ReadFile(in, buf, sizeof(buf), &n, nullptr) && n > 0) {
  }
  ExitProcess(0);
  return 0;
}

static int Fail(const char* what, HRESULT hr) {
  fprintf(stderr, "erro: %s (0x%08lx)\n", what, static_cast<unsigned long>(hr));
  return 1;
}

int main(int argc, char** argv) {
  if (argc < 3) {
    fprintf(stderr, "uso: ahg-audio-capture window <hwnd> | include <pid> | exclude <pid>\n");
    return 2;
  }
  const char* mode = argv[1];
  unsigned long long value = strtoull(argv[2], nullptr, 10);
  DWORD pid = 0;
  bool include = true;
  if (strcmp(mode, "window") == 0) {
    GetWindowThreadProcessId(reinterpret_cast<HWND>(static_cast<uintptr_t>(value)), &pid);
  } else if (strcmp(mode, "include") == 0) {
    pid = static_cast<DWORD>(value);
  } else if (strcmp(mode, "exclude") == 0) {
    pid = static_cast<DWORD>(value);
    include = false;
  }
  if (!pid) return Fail("processo não encontrado", E_INVALIDARG);

  _setmode(_fileno(stdout), _O_BINARY);
  CreateThread(nullptr, 0, WatchStdin, nullptr, 0, nullptr);

  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  if (FAILED(hr)) return Fail("CoInitializeEx", hr);

  AUDIOCLIENT_ACTIVATION_PARAMS params = {};
  params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
  params.ProcessLoopbackParams.TargetProcessId = pid;
  params.ProcessLoopbackParams.ProcessLoopbackMode =
      include ? PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE : PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE;

  PROPVARIANT pv = {};
  pv.vt = VT_BLOB;
  pv.blob.cbSize = sizeof(params);
  pv.blob.pBlobData = reinterpret_cast<BYTE*>(&params);

  ActivationHandler* handler = new ActivationHandler();
  IActivateAudioInterfaceAsyncOperation* asyncOp = nullptr;
  hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient), &pv, handler, &asyncOp);
  if (FAILED(hr)) return Fail("ActivateAudioInterfaceAsync", hr);
  WaitForSingleObject(handler->done, INFINITE);
  if (FAILED(handler->result) || !handler->client) return Fail("ativação do process loopback", handler->result);
  IAudioClient* client = handler->client;

  WAVEFORMATEX fmt = {};
  fmt.wFormatTag = WAVE_FORMAT_PCM;
  fmt.nChannels = 2;
  fmt.nSamplesPerSec = 48000;
  fmt.wBitsPerSample = 16;
  fmt.nBlockAlign = fmt.nChannels * fmt.wBitsPerSample / 8;
  fmt.nAvgBytesPerSec = fmt.nSamplesPerSec * fmt.nBlockAlign;

  hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED,
                          AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
                              AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                          200000, 0, &fmt, nullptr);
  if (FAILED(hr)) return Fail("IAudioClient::Initialize", hr);

  HANDLE evt = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  hr = client->SetEventHandle(evt);
  if (FAILED(hr)) return Fail("SetEventHandle", hr);

  IAudioCaptureClient* capture = nullptr;
  hr = client->GetService(__uuidof(IAudioCaptureClient), reinterpret_cast<void**>(&capture));
  if (FAILED(hr)) return Fail("GetService", hr);

  hr = client->Start();
  if (FAILED(hr)) return Fail("Start", hr);
  fprintf(stderr, "capturando (%s %lu)\n", include ? "include" : "exclude", static_cast<unsigned long>(pid));

  std::vector<BYTE> zeros;
  for (;;) {
    WaitForSingleObject(evt, 200);
    UINT32 packet = 0;
    while (SUCCEEDED(capture->GetNextPacketSize(&packet)) && packet > 0) {
      BYTE* data = nullptr;
      UINT32 frames = 0;
      DWORD flags = 0;
      hr = capture->GetBuffer(&data, &frames, &flags, nullptr, nullptr);
      if (FAILED(hr)) return Fail("GetBuffer", hr);
      size_t bytes = static_cast<size_t>(frames) * fmt.nBlockAlign;
      const BYTE* out = data;
      if (flags & AUDCLNT_BUFFERFLAGS_SILENT) {
        if (zeros.size() < bytes) zeros.assign(bytes, 0);
        out = zeros.data();
      }
      if (bytes && fwrite(out, 1, bytes, stdout) != bytes) return 0;  // pipe fechado
      capture->ReleaseBuffer(frames);
    }
    fflush(stdout);
  }
}
