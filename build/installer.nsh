; 安装时自动部署 WinFsp 文件系统驱动（若尚未安装）
!macro customInstall
  IfFileExists "$PROGRAMFILES32\WinFsp\bin\winfsp-x64.dll" winfsp_ok 0
  IfFileExists "$PROGRAMFILES64\WinFsp\bin\winfsp-x64.dll" winfsp_ok 0
    DetailPrint "正在安装 WinFsp 文件系统驱动..."
    ExecWait '"$SYSDIR\msiexec.exe" /i "$INSTDIR\resources\winfsp.msi" /qn /norestart INSTALLLEVEL=1000' $0
    DetailPrint "WinFsp 安装完成，返回码: $0"
  winfsp_ok:
!macroend

!macro customUnInstall
  ; WinFsp 是系统级共享驱动，卸载 CloudMount 时保留，避免影响其他软件
!macroend
