#include <cstdint>
#include <cstdio>
#include <cstring>
#include <exception>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#elif defined(__linux__)
#include <execinfo.h>
#include <link.h>
#endif

namespace {
std::terminate_handler previous;

void record_fault() {
    void* frames[64];
    std::uintptr_t relocation = 0;
#ifdef _WIN32
    const auto base = reinterpret_cast<std::uintptr_t>(GetModuleHandleW(nullptr));
    const auto* dos = reinterpret_cast<const IMAGE_DOS_HEADER*>(base);
    const auto* image = reinterpret_cast<const IMAGE_NT_HEADERS*>(base + dos->e_lfanew);
    // Windows can relocate the PE header itself. Use offsets within .text.
    const auto* section = IMAGE_FIRST_SECTION(image);
    for (int i = 0; i < image->FileHeader.NumberOfSections; ++i, ++section) {
        if (std::memcmp(section->Name, ".text", 6) == 0) {
            relocation = base + section->VirtualAddress;
            break;
        }
    }
    const int count = CaptureStackBackTrace(0, 64, frames, nullptr);
#elif defined(__linux__)
    dl_iterate_phdr([](dl_phdr_info* info, size_t, void* offset) {
        *static_cast<std::uintptr_t*>(offset) = info->dlpi_addr;
        return 1;
    }, &relocation);
    const int count = backtrace(frames, 64);
#endif
    if (auto* file = std::fopen("cpp-fault.txt", "w")) {
        for (int i = 0; i < count; ++i) {
            // The return address points just past the call that raised the exception.
            const auto pc = reinterpret_cast<std::uintptr_t>(frames[i]) - relocation - 1;
            std::fprintf(file, "%llx\n", static_cast<unsigned long long>(pc));
        }
        std::fclose(file);
    }
#ifdef _WIN32
    SetErrorMode(SEM_NOGPFAULTERRORBOX);
#endif
    previous();
}

struct InstallHandler {
    InstallHandler() { previous = std::set_terminate(record_fault); }
} install;
}
