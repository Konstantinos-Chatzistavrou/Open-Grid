// Apache-2.0 — Standalone Headless C++20 Validation Runner (rs_validation).
//
// Usage:
//   rs_validation                           -> run all registered validation suites
//   rs_validation validation_determinism    -> run a single suite
//   rs_validation --out <dir> [suite_name]  -> write CSV/JSON/MoTeC outputs to <dir>
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <exception>
#include <new>
#include <string>
#include "validation_harness.hpp"

namespace {
thread_local bool g_track_allocs = false;
std::atomic<std::uint64_t> g_alloc_count{0};
}  // namespace

namespace rs::val {

void set_alloc_tracking(bool enabled) { g_track_allocs = enabled; }
std::uint64_t alloc_count() { return g_alloc_count.load(std::memory_order_relaxed); }
void reset_alloc_count() { g_alloc_count.store(0, std::memory_order_relaxed); }

}  // namespace rs::val

// Global operator new/delete instrumentation (only linked into rs_validation, never into rs_core).
// Disabled under ASan/MSan so sanitizer allocators remain authoritative in sanitizer CI jobs.
#if defined(__has_feature)
#  if __has_feature(address_sanitizer) || __has_feature(memory_sanitizer)
#    define RS_VAL_SANITIZER_ACTIVE 1
#  endif
#endif
#if defined(__SANITIZE_ADDRESS__)
#  define RS_VAL_SANITIZER_ACTIVE 1
#endif

#if !defined(RS_VAL_SANITIZER_ACTIVE)
void* operator new(std::size_t size) {
    if (g_track_allocs) g_alloc_count.fetch_add(1, std::memory_order_relaxed);
    void* p = std::malloc(size == 0 ? 1 : size);
    if (!p) throw std::bad_alloc();
    return p;
}

void* operator new[](std::size_t size) {
    if (g_track_allocs) g_alloc_count.fetch_add(1, std::memory_order_relaxed);
    void* p = std::malloc(size == 0 ? 1 : size);
    if (!p) throw std::bad_alloc();
    return p;
}

void* operator new(std::size_t size, const std::nothrow_t&) noexcept {
    if (g_track_allocs) g_alloc_count.fetch_add(1, std::memory_order_relaxed);
    return std::malloc(size == 0 ? 1 : size);
}

void* operator new[](std::size_t size, const std::nothrow_t&) noexcept {
    if (g_track_allocs) g_alloc_count.fetch_add(1, std::memory_order_relaxed);
    return std::malloc(size == 0 ? 1 : size);
}

void operator delete(void* p) noexcept { std::free(p); }
void operator delete[](void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }
void operator delete[](void* p, std::size_t) noexcept { std::free(p); }
void operator delete(void* p, const std::nothrow_t&) noexcept { std::free(p); }
void operator delete[](void* p, const std::nothrow_t&) noexcept { std::free(p); }
#endif

int main(int argc, char** argv) {
    std::string filter;
    for (int i = 1; i < argc; ++i) {
        const std::string arg = argv[i];
        if (arg == "--out" && i + 1 < argc) {
            rs::val::output_dir() = argv[++i];
        } else if (filter.empty()) {
            filter = arg;
        }
    }

    auto& all = rs::val::Registry::all();
    int ran = 0;
    for (auto& [name, fn] : all) {
        if (!filter.empty() && name != filter) continue;
        std::printf("== %s\n", name.c_str());
        try {
            fn();
        } catch (const std::exception& e) {
            std::printf("  [FAIL] exception: %s\n", e.what());
            ++rs::val::failures();
        }
        ++ran;
    }

    if (ran == 0) {
        std::printf("no validation suite named '%s'\n", filter.c_str());
        return 2;
    }
    std::printf("\n%d validation suite(s), %d failed check(s), %d advisory note(s)\n",
                ran, rs::val::failures(), rs::val::advisories());
    return rs::val::failures() == 0 ? 0 : 1;
}
