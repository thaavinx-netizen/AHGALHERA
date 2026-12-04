# Ah Galhera

Um "Discord" só da galera: 5 salas de voz, transmissão de tela 1080p 60fps com som, player de YouTube sincronizado por sala e um chat geral ao vivo. Só para Windows, tudo em português.

## Como é organizado

| Pasta | O que é |
| --- | --- |
| `client/` | O app que todo mundo instala (Electron + React). Fica na bandeja, abre com o Windows e se atualiza sozinho. |
| `server/` | O servidor que roda no PC do Gustavo. Contas, aprovação, salas, chat, player e admin. Também liga o LiveKit, que transmite voz e tela. |
| `native/audio-capture/` | Programinha em C++ que captura o som "só do app" ou "PC inteiro menos o Ah Galhera" (evita eco). |
| `.github/workflows/build.yml` | Gera os instaladores `.exe` no GitHub. |

## Primeira vez (Gustavo)

1. **Tailscale**: instale o [Tailscale](https://tailscale.com/download) no seu PC e entre na sua conta. Cada amigo também instala e cria uma conta. No [painel do Tailscale](https://login.tailscale.com/admin/machines), clique nos três pontinhos do seu PC → **Share…** e mande o link para cada amigo aceitar. Assim eles enxergam só o seu PC, sem abrir porta no roteador.
2. **Servidor**: instale o `AhGalhera-Servidor-Setup-x.y.z.exe`. Ele aparece como ícone na bandeja (perto do relógio) e liga junto com o Windows. Clique no ícone → **Copiar endereço**: é algo como `100.101.102.103:7777`.
3. **App**: instale o `AhGalhera-Setup-x.y.z.exe`, coloque o endereço do servidor e o seu nome. **O primeiro usuário vira o admin automaticamente.**
4. **Amigos**: instalam o app, colocam o mesmo endereço e um nome. O app mostra um código (ex.: `K7P-2QX`). Eles te mandam o código, você abre o **Painel do admin** (ícone de escudo) e clica em **Aprovar**.

## Gerar os instaladores

No GitHub, vá em **Actions → Build Windows → Run workflow**. Quando terminar, baixe o arquivo `instaladores` na página da execução.

### Atualização automática

O app procura atualização a cada 15 minutos e instala na hora, mesmo em call. Como o código fica num repositório privado, os instaladores são publicados num repositório **público** só de releases:

1. Crie um repositório público vazio chamado `ah-galhera-releases` na mesma conta.
2. Crie um token em GitHub → Settings → Developer settings → Fine-grained tokens, com acesso **Contents: Read and write** só no `ah-galhera-releases`.
3. No repositório privado, em Settings → Secrets and variables → Actions, crie o segredo `RELEASES_TOKEN` com esse token.
4. Opcional: crie a variável `DEFAULT_SERVER` com o endereço do servidor (ex.: `100.101.102.103:7777`), para os amigos nem precisarem digitar.
5. Para lançar uma versão nova: crie uma tag `v1.0.1` (ou maior). O workflow publica o app no `ah-galhera-releases` e todo mundo atualiza sozinho.

O link para os amigos baixarem fica em `https://github.com/<seu-usuário>/ah-galhera-releases/releases/latest`.

## Configuração do servidor (opcional)

Fica em `%APPDATA%\Ah Galhera Servidor\config.json` (menu da bandeja → **Abrir pasta de dados**):

- `rooms`: nomes das 5 salas.
- `youtubeApiKey`: opcional. Sem chave, a busca usa o YouTube direto e funciona normalmente; com uma chave da YouTube Data API v3 fica mais estável.
- `nodeIp`: deixe vazio para usar o IP do Tailscale automaticamente.
- Portas: 7777 (app), 7880 e 7881 TCP, 7882 UDP (voz e tela). O instalador já libera no Firewall do Windows.

Depois de mudar, clique em **Desligar servidor** na bandeja e abra de novo.

## Desenvolvimento

```bash
# servidor (Linux/Windows), precisa do livekit-server em server/bin
cd server && npm install && npm start

# app no navegador (modo de teste, sem bandeja/PTT global/áudio por processo)
cd client && npm install && npm run dev

# app no Electron
cd client && npm run app
```
