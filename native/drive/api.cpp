// The C calls of junction_drive.h over Episode. No exception leaves the library.
#include "junction_drive.h"

#include "episode.h"

#include <algorithm>
#include <atomic>
#include <cfenv>
#include <thread>
#include <type_traits>
#include <vector>

using junction::drive::DriveError;
using junction::drive::Episode;

struct jd_drive {
    std::unique_ptr<Episode> episode;
    std::atomic<bool> busy{false};
    std::string error, code;
};

namespace {

struct LastError {
    std::string message, code;
};
LastError& last_error() {
    thread_local LastError error;
    return error;
}

// The core works in the default floating-point modes; a library of the caller may have set others on this thread.
class PlainArithmetic {
public:
    PlainArithmetic() {
        std::fegetenv(&caller_);
        std::fesetenv(FE_DFL_ENV);
    }
    ~PlainArithmetic() { std::fesetenv(&caller_); }

private:
    std::fenv_t caller_;
};

// Runs `use`; a failure is kept for jd_error, and with the drive if there is one.
template <typename Use>
bool guarded(jd_drive* drive, Use use) noexcept {
    std::string message, code = "engine_error";
    try {
        const PlainArithmetic plain;
        use();
        return true;
    } catch (const DriveError& error) {
        message = error.what();
        code = error.code;
    } catch (const std::exception& error) {
        message = error.what();
    } catch (...) {
        message = "unknown failure";
    }
    if (drive) {
        drive->error = message;
        drive->code = code;
    }
    last_error() = {std::move(message), std::move(code)};
    return false;
}

// One thread at a time in a drive.
template <typename Use>
bool with(jd_drive* drive, Use use) noexcept {
    if (!drive || drive->busy.exchange(true)) {
        last_error() = {drive ? "the drive is in use on another thread" : "no drive", "protocol"};
        return false;
    }
    const bool done = guarded(drive, [&] { use(*drive->episode); });
    drive->busy = false;
    return done;
}

}  // namespace

int32_t jd_abi(void) { return JD_ABI; }
const char* jd_error(void) { return last_error().message.c_str(); }
const char* jd_error_code(void) { return last_error().code.c_str(); }
const char* jd_drive_error(const jd_drive* drive) { return drive->error.c_str(); }
const char* jd_drive_error_code(const jd_drive* drive) { return drive->code.c_str(); }

jd_drive* jd_open(const char* directory, const jd_options* options) {
    std::unique_ptr<jd_drive> drive;
    const bool done = guarded(nullptr, [&] {
        if (!directory || !options) throw DriveError("protocol", "jd_open needs a directory and options");
        drive = std::make_unique<jd_drive>();
        drive->episode = std::make_unique<Episode>(directory, *options);
    });
    return done ? drive.release() : nullptr;
}

int32_t jd_close(jd_drive* drive) {
    if (!with(drive, [](Episode&) {})) return -1;
    delete drive;
    return 0;
}

int32_t jd_reset(jd_drive* drive, const jd_arrays* arrays, jd_result* result) {
    return with(drive, [&](Episode& episode) {
        episode.reset(arrays);
        if (result) *result = episode.result();
    }) ? 0 : -1;
}

int32_t jd_step(jd_drive* drive, const jd_action* action, jd_result* result) {
    return with(drive, [&](Episode& episode) {
        episode.step(action ? *action : jd_action{});
        if (result) *result = episode.result();
    }) ? 0 : -1;
}

int32_t jd_step_many(jd_drive* const* drives, const jd_action* actions, jd_result* results, int32_t* status, int32_t count, int32_t threads) {
    std::atomic<int32_t> next{0}, failed{0};
    const auto work = [&] {
        for (int32_t at; (at = next.fetch_add(1)) < count;) {
            status[at] = jd_step(drives[at], &actions[at], &results[at]);
            if (status[at]) ++failed;
        }
    };
    std::vector<std::thread> others;
    try {
        for (int32_t at = 1; at < std::min(threads, count); ++at) others.emplace_back(work);
    } catch (...) {
        // No more threads to be had: those there are do the work.
    }
    work();
    for (std::thread& one : others) one.join();
    return failed;
}

const char* jd_reply(jd_drive* drive, int32_t with_obs) {
    const char* text = nullptr;
    with(drive, [&](Episode& episode) { text = episode.reply(with_obs != 0).c_str(); });
    return text;
}

const char* jd_scene(jd_drive* drive) {
    const char* text = nullptr;
    with(drive, [&](Episode& episode) { text = episode.scene().c_str(); });
    return text;
}

const char* jd_frame(jd_drive* drive) {
    const char* text = nullptr;
    with(drive, [&](Episode& episode) { text = episode.frame().c_str(); });
    return text;
}
