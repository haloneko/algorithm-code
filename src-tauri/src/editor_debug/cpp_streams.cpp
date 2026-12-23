#include <cstdio>

#ifdef _WIN32
#include <cstdlib>
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

static bool wait_for_debugger() {
    if (!std::getenv("ALGORITHM_CODE_DEBUG_WAIT")) {
        return false;
    }

    auto *ready = std::fopen("debug-ready", "wb");
    if (!ready || std::fprintf(ready, "%lu\n", GetCurrentThreadId()) < 0 ||
        std::fclose(ready) != 0) {
        std::_Exit(EXIT_FAILURE);
    }

    // The app attaches and installs breakpoints while the draft is still at this gate.
    const DWORD started = GetTickCount();
    while (GetFileAttributesA("debug-start") == INVALID_FILE_ATTRIBUTES) {
        if (GetTickCount() - started >= 30000) {
            std::_Exit(EXIT_FAILURE);
        }
        Sleep(20);
    }

    auto *start = std::fopen("debug-start", "rb");
    if (!start) {
        std::_Exit(EXIT_FAILURE);
    }
    const bool interactive = std::fgetc(start) == '1';
    int next = 0;
    while ((next = std::fgetc(start)) != EOF && next != '\n') {}
    char directory[32768]{};
    const bool has_directory = std::fgets(directory, sizeof(directory), start) != nullptr;
    std::fclose(start);
    for (char *ch = directory; *ch; ++ch) {
        if (*ch == '\r' || *ch == '\n') {
            *ch = '\0';
            break;
        }
    }
    if (has_directory && directory[0]) {
        wchar_t wide_directory[32768]{};
        const int length = MultiByteToWideChar(CP_UTF8, 0, directory, -1, wide_directory,
                                               static_cast<int>(sizeof(wide_directory) / sizeof(wide_directory[0])));
        if (length == 0 || !SetCurrentDirectoryW(wide_directory)) {
            std::_Exit(EXIT_FAILURE);
        }
    }
    return interactive;
}
#endif

// Keep program streams separate from GDB/MI. MinGW GDB does not apply shell redirections.
static void redirect_debug_streams(bool interactive) {
    if (!interactive) {
        std::freopen("input.txt", "rb", stdin);
    }
    std::freopen("output.txt", "wb", stdout);
    std::freopen("error.txt", "wb", stderr);
    std::setvbuf(stdout, nullptr, _IONBF, 0);
}

#ifdef _WIN32
__attribute__((constructor(101)))
#else
__attribute__((constructor))
#endif
static void redirect_debug_streams_constructor() {
    bool interactive = false;
#ifdef _WIN32
    interactive = wait_for_debugger();
#endif
    redirect_debug_streams(interactive);
}
