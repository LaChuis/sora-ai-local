Set WshShell = CreateObject("WScript.Shell")
strCurrentDir = Replace(WScript.ScriptFullName, WScript.ScriptName, "")
WshShell.Run "powershell.exe -WindowStyle Hidden -NoProfile -ExecutionPolicy Bypass -File """ & strCurrentDir & "iniciar_sora.ps1""", 0, False
