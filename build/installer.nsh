; MyTrading installer additions (electron-builder NSIS include).
;
; Adds a shortcut that starts the app as the desktop widget: the same page in a
; small, always-on-top window (--widget). Both shortcuts go away on uninstall.

!macro customInstall
  CreateShortCut "$DESKTOP\MyTrading Widget.lnk" "$INSTDIR\MyTrading.exe" "--widget"
  CreateShortCut "$SMPROGRAMS\MyTrading Widget.lnk" "$INSTDIR\MyTrading.exe" "--widget"
!macroend

!macro customUnInstall
  Delete "$DESKTOP\MyTrading Widget.lnk"
  Delete "$SMPROGRAMS\MyTrading Widget.lnk"
!macroend
