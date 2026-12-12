' Start iPhone Pointer hidden (no window). Log: data\server.log
Set sh = CreateObject("WScript.Shell")
dir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
sh.Environment("Process")("NO_OPEN") = "1"
sh.Run "cmd /c node server.js > data\server.log 2>&1", 0, False
