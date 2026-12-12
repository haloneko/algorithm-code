import builtins
import importlib
import json
import runpy


def core_builtins():
    # Explicit globals take precedence. Keep implicit names out of the debugger's variable list.
    names = vars(builtins).copy()
    with open("imports.json", encoding="utf-8") as file:
        modules = json.load(file)
    for module_name, members in modules.items():
        try:
            module = importlib.import_module(module_name)
        except ImportError:
            continue
        names.setdefault(module_name, module)
        for member in members:
            if hasattr(module, member):
                names.setdefault(member, getattr(module, member))
    return names


if __name__ == "__main__":
    runpy.run_path("solution.py", init_globals={"__builtins__": core_builtins()}, run_name="__main__")
