; Автозапуск ставит само приложение. После удаления программы запись в реестре не должна оставаться.
; При обновлении старый удалитель тоже работает, тогда запись сохраняется.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
  ${endIf}
!macroend
