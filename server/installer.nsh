; Libera as portas do servidor no Firewall do Windows.
!macro customInstall
  nsExec::Exec 'netsh advfirewall firewall delete rule name="Ah Galhera Servidor"'
  nsExec::Exec 'netsh advfirewall firewall add rule name="Ah Galhera Servidor" dir=in action=allow protocol=TCP localport=7777,7880,7881 profile=any'
  nsExec::Exec 'netsh advfirewall firewall add rule name="Ah Galhera Servidor" dir=in action=allow protocol=UDP localport=7882 profile=any'
!macroend
!macro customUnInstall
  nsExec::Exec 'netsh advfirewall firewall delete rule name="Ah Galhera Servidor"'
!macroend
