!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$LOCALAPPDATA\slateforge-updater"
  ${endIf}
!macroend
