# JB Run Widget

A JetBrains-style **Run widget** and **Run/Debug Configurations** dialog for VS Code. Pick a configuration, then Run, Debug, Stop or Rerun it from the status bar, and edit configurations in forms like those of PyCharm, WebStorm, RustRover, GoLand and IntelliJ IDEA.

Everything is stored in the usual `.vscode/launch.json`, so VS Code's own Run and Debug view has the same configurations.

![FastAPI configuration with grouped configurations in the sidebar](docs/screenshots/configurations.png)

## Run widget

On the right of the status bar:

- the selected configuration with the icon of its type (Python, FastAPI, Django, npm, Cargo, Go…). Click it to pick another one from the list, which shows the icons in color: ▷ and 🐞 next to each start it right away, the configurations of a folder are under its name, and Current File and Edit Configurations… are at the bottom of the list;
- ▷ **Run** starts the configuration without the debugger. While it runs, it turns into ↻ Rerun;
- 🐞 **Debug** starts it under the debugger. While debugging, it turns into ↻ Rerun;
- ■ **Stop**, while the configuration runs.

Run, Debug and Stop are also at the top right of editors (the `jbRunWidget.editorTitleButtons` setting turns them off).

**Current File**, as in the newer JetBrains IDEs: with it selected, Run and Debug run the file of the editor as a whole, the way ⌃⇧R does (see below): a Python script, all the tests of a pytest file, a JavaScript or TypeScript file, a Go main package or the tests of a Go package, a Rust binary or test target. On a file with nothing to run, Run and Debug are greyed out.

Starting a configuration that is already running asks to stop and rerun it, unless **Allow multiple instances** is on for it. Configurations that attach to a running process (Python Remote Debug, Attach to Node.js, Remote JVM Debug) have Debug only, as in JetBrains IDEs.

## Run and Debug windows

![Debug window showing the command line, captured output, and breakpoint controls](docs/screenshots/debug.png)

What the widget starts shows up in the **Run** and **Debug** windows of the panel, next to the Terminal, as in JetBrains IDEs:

- a tab per configuration, with the icon of its type and a green dot while it runs. Running it again uses its tab; another instance of it gets a tab of its own, "Run (1)". The middle button or × closes a tab; its menu (right click) has Close Tab, Close Other Tabs, Close All Tabs and **Pin Tab**. A pinned tab keeps its output: the next start of the configuration gets another tab, and Close Other Tabs and Close All Tabs leave it;
- **Rerun** and **Stop** above the output; in the Debug window also Resume, Pause, Step Over, Step Into and Step Out, then **View Breakpoints** (VS Code's Breakpoints view) and **Mute Breakpoints**, which turns all breakpoints off and on. Threads, variables and the call stack are in VS Code's Run and Debug view;
- ⋮ next to them: **Modify Run Configuration…** opens the configuration of the tab in the dialog (a temporary one has **Save Configuration** instead), and Pin Tab;
- when the program stops at a breakpoint, the Debug window comes forward on its tab, as in JetBrains IDEs; the focus stays in the editor, at the breakpoint;
- the output, starting with the command line, as in JetBrains IDEs: `/…/.venv/bin/python -m uvicorn app.main:app --reload`, `/opt/homebrew/bin/npm run dev`, `cargo run --bin core`. Errors (stderr) are in red, the program's colors are kept, and there are links: a file with a line number (a Python traceback, `src/main.rs:10:5`) opens in the editor, a URL in the browser. When the program ends, the tab says "Process finished with exit code 0";
- on the left: the previous and next file of a traceback, soft wrap, scroll to the end and Clear All;
- ⌘F (Ctrl+F) finds in the output: Enter and ⇧Enter go through the matches, Aa matches case, .* takes a regular expression.

The output comes from the debugger, so for these starts the debugger's own console is used whatever launch.json says; launch.json doesn't change, and F5 in VS Code works as before. The windows have no keyboard input: for a program that reads it (`input()`, prompts), turn off `jbRunWidget.outputWindows` and it runs where its configuration says, a terminal for example.

## Run what is at hand

⌃⇧R runs what the caret is on and ⌃⇧D debugs it, as in JetBrains IDEs (Ctrl+Shift+F10 and Ctrl+Shift+F9 on Windows and Linux; Run and Debug in the context menu of the editor too):

- a Python script, from its folder with the project on PYTHONPATH, as PyCharm does;
- the pytest test under the caret, its class, or the whole test file;
- a JavaScript or TypeScript file;
- a Go main package, or the Go test under the caret;
- a Rust binary (`cargo run`), or the test under the caret.

When launch.json has a configuration that runs the same, that one runs. Otherwise a temporary configuration is made, as JetBrains does: the list of the widget shows it under Temporary, with a button that saves it into launch.json. The five latest are kept while the window is open.

Above Python's `if __name__ == "__main__":` and Go's `func main()` there are "▷ Run | Debug" links; the `jbRunWidget.codeLens` setting turns them off.

## Run/Debug Configurations

**Edit Configurations…** opens the dialog above the whole window:

- on the left, the configurations grouped by type. **+** adds one: type to search the list. **−** removes the selected configurations, **⧉** copies the selected one;
- **folders**, as in JetBrains IDEs: 📁 puts the selected configurations (⌘-click or Ctrl-click and ⇧-click select several) into a new folder of their type and lets you name it; drag configurations into a folder, out of it, or between others to change their order. **↓a** sorts the configurations of the selected folder or type by name. Removing a folder keeps its configurations;
- on the right, the form of the selected configuration: Name, Allow multiple instances, the fields of its type, and **Before launch** (a task to run first). **Edit as JSON** shows the launch.json entry itself, for anything the form doesn't cover;
- Run, Debug, Cancel, Apply and OK at the bottom.

The forms follow the JetBrains IDEs:

| Type | What it starts | Debugger extension |
|---|---|---|
| Python | a script or a module, with parameters | Python Debugger |
| FastAPI | an application with Uvicorn, Hypercorn or `fastapi dev`. The application name is found in the file | Python Debugger |
| Django Server | `manage.py runserver` with host, port, options, No reload and Run browser | Python Debugger |
| Flask Server | `flask run` for a script, a module or a custom target, with FLASK_DEBUG | Python Debugger |
| pytest | the tests in a file, a folder or a module, with keywords (`-k`) and arguments | Python Debugger |
| Python Remote Debug | attaches to a process through `debugpy` (connect or listen) or to a local process, with path mappings | Python Debugger |
| Node.js | a JavaScript file, with Node parameters and application parameters | built in |
| npm | a script of a package.json with npm, yarn or pnpm. The scripts of the package.json are listed | built in |
| JavaScript Debug | a URL in Chrome or Edge | built in |
| Attach to Node.js | a Node.js process started with `--inspect` | built in |
| Cargo | `cargo run`, `cargo test` or `cargo bench` with their options, program arguments after `--` | CodeLLDB |
| Go Build | a package or a file | Go |
| Go Test | the tests of a package, with a pattern | Go |
| Application | a Java main class, with VM options and program arguments | Debugger for Java |
| Remote JVM Debug | a JVM started with the JDWP agent. The form shows the arguments to start it with | Debugger for Java |
| Compound | several configurations, all at once or in turn | — |

Under the form, what is wrong with the configuration, as JetBrains IDEs show it: a file that isn't there, an interpreter that is gone, a script that package.json doesn't have. With an error Run and Debug are off (the configuration can still be saved), and ⌃R on it says what is wrong instead of starting. A compound doesn't start either while one of its configurations has an error.

The Python types have an **Environment** section as in PyCharm: environment variables, env file, Python interpreter, interpreter options, working directory, Add content roots to PYTHONPATH, and the console to run in. The interpreter list has the virtual environments of the project and of its folders (`backend/.venv`…) and the interpreters on PATH; the folder button next to it picks any interpreter or virtual environment folder.

Configurations of any other debugger (C/C++, PlatformIO, containers and so on) get a form built from the settings that debugger describes.

When the debugger of a type isn't installed, its form says which extension it needs and has an **Install** button. The form works as soon as the extension is installed.

Paths are shown in full, as in JetBrains IDEs, and saved relative to `${workspaceFolder}`. Saving changes only what you edited: the comments and formatting of launch.json stay, and Undo in the launch.json editor takes the change back. Allow multiple instances is kept by the extension for the workspace, because launch.json has no such setting. Renaming a configuration renames it in the compounds that run it too.

A folder is the `presentation.group` of its configurations in launch.json, which VS Code's own list of configurations groups by too; an empty folder isn't saved. The order of the tree is that of launch.json: sorting and dragging move the entries there, with the comments above them.

## Compounds in turn

![Compound configuration with readiness checks for a port, process exit, and console output](docs/screenshots/compound.png)

A **Compound** runs several configurations with one click. VS Code starts them all at once; the widget can start them in turn, for a product whose core has to be up before its backends, and the backends before the frontends:

- the form of a compound lists its configurations in the order they start: **+** adds one (from another folder of the workspace too), **−** removes it, ↑ and ↓ move it;
- **Ready when** says when the configurations below one may start: when it has **started** (right away, as before), when its **port is open** (something on this machine accepts connections on it), when its **output has** a text (`Application startup complete`), or when it has **finished** with exit code 0 (a migration, a build);
- while they wait, the status bar says what for. If the configuration they wait for stops first, they aren't started, and a message says why. Stop stops the waiting too.

The order is that of the compound in launch.json, and what each configuration waits for is kept in it too:

```json
{
  "name": "Platform",
  "configurations": ["Core", "Migrate", "Backend", "Web"],
  "waitFor": {
    "Core": { "port": 7000 },
    "Migrate": { "exit": true },
    "Backend": { "output": "Application startup complete" }
  }
}
```

VS Code's own Run and Debug view still starts such a compound all at once.

## Find configurations in the project

Don't know where to start with launch.json? **Find Configurations in Project…** (the wand button above the list of configurations, or the command palette) looks through the project for what can be run:

- the scripts of every package.json that start something (dev, start, serve, preview, watch, test), with npm, yarn or pnpm, whichever the project uses;
- FastAPI and Flask apps, Django's `manage.py` and pytest tests. Each one runs in the folder of its own project, with that project's virtual environment, so several backends in one repository work as they are;
- Cargo binaries and Go main packages.

Check what to add. What launch.json already has is marked and isn't added twice. **Also add a Compound of them** starts them all with one click. The new configurations are saved with OK or Apply, as usual.

When launch.json has no configurations yet, the dialog looks for them by itself when it opens.

## Configurations from JetBrains IDEs

Open a folder that has run configurations of PyCharm, WebStorm, RustRover, GoLand or IntelliJ IDEA (in `.idea` or `.run`), and they are added to launch.json by themselves, named like **FastAPI Run (from JB)**: Python, FastAPI, Django Server, Flask Server, pytest, npm, Node.js, JavaScript Debug, Attach to Node.js, Cargo, Go Build, Go Test, Application, Remote JVM Debug and compounds of them. The interpreter, environment variables, working directory and the folder they are in come along.

Each configuration comes over once. Remove it here and it stays removed. Configurations you add in the IDE later come over too; changes made there to the ones already here don't. Ones without a counterpart (Docker, Shell Script and the like) are skipped, as is anything launch.json already runs the same way. The `jbRunWidget.importFromJetBrains` setting turns this off.

## Keyboard

| | macOS | Windows and Linux |
|---|---|---|
| Run | ⌃R | Shift+F10 |
| Debug | ⌃D | Shift+F9 |
| Pick a configuration and run it | ⌃⌥R | Alt+Shift+F10 |
| Pick a configuration and debug it | ⌃⌥D | Alt+Shift+F9 |
| Run what the caret is on | ⌃⇧R | Ctrl+Shift+F10 |
| Debug what the caret is on | ⌃⇧D | Ctrl+Shift+F9 |
| Stop | ⌘F2 | Ctrl+F2 |

Stop works as in JetBrains IDEs: with one configuration running it stops it; with several, it lists them to pick the one to stop, with **Stop All** at the bottom (or press Stop again).

Run, Debug and the picking keys are left to the terminal while it has focus; ⌃⇧R and ⌃⇧D work in the editor. On macOS, ⌃R and ⌃D take the place of VS Code's Open Recent and Delete, ⌃⇧R that of Refactor…, and ⌘F2 is Stop only while something runs.

To start a particular configuration with a key of your own, pass its name:

```json
{ "key": "ctrl+alt+b", "command": "jbRunWidget.run", "args": "Backend" }
```

`jbRunWidget.debug` works the same way.

In the dialog: ⌘Enter (Ctrl+Enter) is OK, Esc is Cancel, and in the list of configurations ⌘D (Ctrl+D) copies the selected one and Delete removes it.

## Requirements

VS Code 1.90 or newer, and the debugger extensions from the table for the types you use. The dialog opens above the window in VS Code versions with modal editors (the `workbench.editor.useModal` setting); otherwise it opens as an editor tab.

## Related extensions

- [JB Commit Panel](https://marketplace.visualstudio.com/items?itemName=DrFormat.jb-commit-panel) brings a JetBrains-style Git commit panel to VS Code.
- [JB Dark](https://marketplace.visualstudio.com/items?itemName=DrFormat.pycharm-dark-theme) is a Darcula-inspired color and file icon theme for VS Code.

## License

MIT. The licenses of the bundled open-source libraries are in ThirdPartyNotices.txt, which comes with the extension.
