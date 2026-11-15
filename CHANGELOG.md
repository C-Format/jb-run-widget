# Changelog

## 0.8.0

- The **Run and Debug windows** start with the command line, as JetBrains IDEs do: the interpreter and the script or module for Python, node or npm with its full path, the Cargo command, and so on.
- The Debug window has **View Breakpoints** and **Mute Breakpoints**.
- **Icons of the types** in the widget: the status bar shows the icon of the configuration's type (Python, FastAPI, Django, Flask, pytest, Node.js, npm, JavaScript, Cargo, Go), and the list shows them in color, as the dialog does.

## 0.7.0

- **Compounds in turn**: the configurations of a compound can start one after another, each when the ones above it are ready: when a port is open, when the output has a text, or when it has finished. The status bar says what they wait for; if that configuration stops first, the rest isn't started and a message says why. Kept in the compound in launch.json (`waitFor`).
- The form of a compound lists its configurations in the order they start: + adds one (from another folder of the workspace too), − removes it, ↑ ↓ move it.
- Renaming a configuration in the dialog renames it in the compounds that run it.
- A compound with a configuration that can't run (a file that isn't there…) says so instead of starting.
- After Rerun, a compound shows as running again.

## 0.6.0

- **⌃⇧R / ⌃⇧D** (Ctrl+Shift+F10 / F9) run or debug what the caret is on, as in JetBrains IDEs: a Python script, the pytest test under the caret, a JavaScript or TypeScript file, a Go main package or test, a Rust binary or test. A configuration of launch.json that runs the same is used; otherwise a **temporary configuration** is made, listed under Temporary in the widget with a Save button. Also in the editor's context menu, and as "▷ Run | Debug" above Python's `if __name__ == "__main__":` and Go's `func main()`.
- **Errors in the form**, as in JetBrains IDEs: a file that isn't there, a missing interpreter, a script package.json doesn't have. Run and Debug are off then; ⌃R on such a configuration says what is wrong instead of starting it.
- **⌘F in the Run and Debug windows**: matches lit up, Enter / ⇧Enter through them, match case, regular expressions.

## 0.5.0

- **Run and Debug windows**, as in JetBrains IDEs: a tab per started configuration (several instances: "Run (1)") with a green dot while it runs; Rerun and Stop, and in the Debug window Resume, Pause and the steps; the output with stderr in red, colors, and links to files with line numbers and to URLs; "Process finished with exit code N"; soft wrap, scroll to the end, Clear All. Keyboard input isn't supported there: `jbRunWidget.outputWindows` turns the windows off.

## 0.4.0

- **Configurations from JetBrains IDEs** come into launch.json by themselves when a folder is opened, named "… (from JB)": the run configurations of PyCharm, WebStorm, RustRover, GoLand and IntelliJ IDEA in `.idea` and `.run` (Python, FastAPI, Django, Flask, pytest, npm, Node.js, JavaScript Debug, Cargo, Go, Java and compounds), with their interpreter, environment and working directory. Each comes over once: removed ones stay removed, later changes made in the IDE aren't carried over, new ones are. The rest is skipped. Setting: `jbRunWidget.importFromJetBrains`.

## 0.3.0

- **Find Configurations in Project…** (the wand button in the dialog, or the command palette): npm scripts of every package.json, FastAPI, Flask and Django apps, pytest, Cargo binaries and Go main packages, ready to add with a click, and a Compound of them to start them all at once. Each Python app runs in the folder of its project with that project's virtual environment. What launch.json already has is marked. With no configurations yet, the dialog looks by itself.
- Python interpreter: the folder button picks any interpreter or virtual environment folder. The virtual environments of the project's folders (`backend/.venv`…) are listed too.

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
