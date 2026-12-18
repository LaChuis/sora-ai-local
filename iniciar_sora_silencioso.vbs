Set WshShell = CreateObject("WScript.Shell")
strCurrentDir = Replace(WScript.ScriptFullName, WScript.ScriptName, "")
electronExe = strCurrentDir & "frontend-pet\node_modules\electron\dist\electron.exe"
WshShell.CurrentDirectory = strCurrentDir & "frontend-pet"
WshShell.Run """" & electronExe & """ .", 0, False
