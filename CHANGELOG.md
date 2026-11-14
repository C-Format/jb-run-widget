# Changelog

## 0.2.0

- New configuration types with JetBrains-style forms: **Django Server**, **Flask Server**, **pytest**, **Python Remote Debug**, **Node.js**, **npm**, **JavaScript Debug**, **Attach to Node.js**, **Cargo** (through CodeLLDB), **Go Build**, **Go Test**, **Application** and **Remote JVM Debug** (Java).
- The **+** list groups the types by language; type to search it. The installed debuggers without a form of their own and the types whose debugger isn't installed are at the bottom.
- The form of a type whose debugger isn't installed has an **Install** button and works as soon as the extension is.
- npm: the Scripts list comes from the package.json.
- Configurations that attach to a running process have Debug only, as in JetBrains IDEs.
- `jbRunWidget.run` and `jbRunWidget.debug` take the name of a configuration, for keybindings.
- Python: choosing Module name before typing the module no longer switches back to Script path.

## 0.1.0

- Run widget in the status bar: the configuration, Run, Debug, Stop and Rerun; the same buttons at the top right of editors; JetBrains keys.
- Run/Debug Configurations dialog with forms for FastAPI, Python and Compound, a form from the debugger's settings for any other type, and Edit as JSON.
