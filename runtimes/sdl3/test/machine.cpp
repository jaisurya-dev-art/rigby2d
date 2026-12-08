// SPDX-License-Identifier: MIT OR Apache-2.0
// Checks that a Character plays a state machine exactly like the C++ runtime's StateMachine (which
// the golden tests compare with the editor), that the tracks' speed scales the machine's time, and
// that stopping the machine hands the character back to its tracks. Needs SDL3 (no window: a
// software renderer draws into a surface).
//
//   g++ -std=c++17 -O2 -I runtimes/sdl3/include -I runtimes/defold/rigby2d/include runtimes/sdl3/test/machine.cpp runtimes/sdl3/src/rigby_sdl.cpp runtimes/defold/rigby2d/commonsrc/rigby_*.cpp -lSDL3 -o machine
//   ./machine [repo root]

#include "rigby_sdl.h"

#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

using namespace rigby;

static int failures = 0;
#define CHECK(cond, ...)                      \
    do {                                      \
        if (!(cond)) {                        \
            std::printf("FAIL: " __VA_ARGS__); \
            std::printf("\n");                \
            failures++;                       \
        }                                     \
    } while (0)

static std::string read_file(const std::string& p) {
    std::ifstream f(p, std::ios::binary);
    return std::string(std::istreambuf_iterator<char>(f), std::istreambuf_iterator<char>());
}

/// Decodes base64 (the golden file keeps the .skel export that way).
static std::string base64(const std::string& in) {
    std::string out;
    int value = 0, bits = 0;
    for (char ch : in) {
        const char* digits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        const char* at = ch ? std::strchr(digits, ch) : nullptr;
        if (!at) continue;
        value = (value << 6) | (int)(at - digits);
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push_back((char)((value >> bits) & 0xff));
        }
    }
    return out;
}

/// Largest difference between two poses' bone world transforms.
static double pose_diff(const Pose& a, const Pose& b) {
    double worst = 0;
    for (size_t i = 0; i < a.world.size(); i++) {
        const Affine &x = a.world[i], &y = b.world[i];
        const double d[6] = {x.a - y.a, x.b - y.b, x.c - y.c, x.d - y.d, x.tx - y.tx, x.ty - y.ty};
        for (double v : d) worst = std::fmax(worst, std::fabs(v));
    }
    return worst;
}

/// The inputs the test sets at a frame (the same on the character and the reference machine).
static void drive(StateMachine& m, int frame) {
    if (frame == 5) m.set("speed", MachineValue::number(0.3));
    if (frame == 15) m.set("speed", MachineValue::number(0.8));
    if (frame == 25) m.fire("jump");
    if (frame == 45) m.set("grounded", MachineValue::boolean(true));
    if (frame == 55) m.set("move", MachineValue::vector(0.5, 0.3));
}

int main(int argc, char** argv) {
    const std::string root = argc > 1 ? std::string(argv[1]) + "/" : std::string();
    const std::string text = read_file(root + "runtimes/rust/rigby-runtime/tests/golden/machine.golden.json");
    Json golden;
    std::string err;
    if (text.empty() || !Json::parse(text.data(), text.size(), golden, err)) {
        std::printf("FAIL: run from the repository root (or pass it): %s\n", err.c_str());
        return 1;
    }
    const std::string skel = base64(golden.get("skel").s);  // the machine travels in the .skel's block
    const std::string name = golden.str_or("machine", "");

    SDL_Surface* surface = SDL_CreateSurface(320, 240, SDL_PIXELFORMAT_RGBA32);
    SDL_Renderer* renderer = surface ? SDL_CreateSoftwareRenderer(surface) : nullptr;
    if (!renderer) {
        std::printf("FAIL: software renderer: %s\n", SDL_GetError());
        return 1;
    }

    sdl::Skeleton skeleton;
    CHECK(skeleton.load_memory(renderer, (const uint8_t*)skel.data(), skel.size(), "", 0, "", err), "load: %s", err.c_str());

    // An unknown machine fails and leaves the tracks playing.
    {
        sdl::Character c(skeleton);
        c.state.set_animation(skeleton.data, 0, skeleton.data.animations[0].name, true, 0.0);
        std::string e;
        CHECK(!c.use_state_machine("no such machine", e), "an unknown machine is refused");
        CHECK(!e.empty(), "the refusal says why");
        CHECK(!c.machine, "no machine after a refusal");
        CHECK(c.state.tracks.size() > 0 && c.state.tracks[0], "the tracks still play");
        CHECK(c.machine_events().empty(), "no machine events without a machine");
    }

    // The character matches a plain StateMachine frame by frame, at its tracks' speed.
    for (double speed : {1.0, 2.0}) {
        sdl::Character c(skeleton);
        c.state.speed = speed;
        c.state.set_animation(skeleton.data, 0, skeleton.data.animations[0].name, true, 0.0);
        if (!c.use_state_machine(name, err)) {
            std::printf("FAIL: use_state_machine: %s\n", err.c_str());
            return 1;
        }
        CHECK(c.state.tracks.empty() || !c.state.tracks[0], "the tracks are cleared");
        CHECK(c.events().empty(), "no track events left over");

        StateMachine ref;
        Pose ref_pose(skeleton.data);
        CHECK(ref.init(skeleton.data, name, err), "reference: %s", err.c_str());
        const double dt = 1.0 / 60.0;
        double worst = 0;
        size_t events = 0, ref_events = 0;
        for (int f = 0; f < 120; f++) {
            drive(*c.machine, f);
            drive(ref, f);
            c.update(dt);
            ref.update(skeleton.data, dt * speed);
            ref.apply(skeleton.data, ref_pose);
            worst = std::fmax(worst, pose_diff(c.pose, ref_pose));
            events += c.machine_events().size();
            ref_events += ref.drain_events().size();
            c.draw(renderer, sdl::View(160, 200, 1.0f));
        }
        CHECK(worst == 0, "speed %g: the character differs from the machine by %g", speed, worst);
        CHECK(events == ref_events && events > 0, "speed %g: %zu events, the machine reported %zu", speed, events, ref_events);
    }

    // Stopping the machine hands the character back to its tracks.
    {
        sdl::Character c(skeleton);
        CHECK(c.use_state_machine("", err), "the first machine: %s", err.c_str());
        c.update(0.1);
        c.stop_state_machine();
        CHECK(!c.machine, "stopped");
        c.state.set_animation(skeleton.data, 0, skeleton.data.animations[0].name, true, 0.0);
        c.update(0.1);
        Pose expect(skeleton.data);
        AnimationState s;
        s.set_animation(skeleton.data, 0, skeleton.data.animations[0].name, true, 0.0);
        s.update(skeleton.data, 0.1);
        s.apply(skeleton.data, expect);
        CHECK(pose_diff(c.pose, expect) < 1e-12, "the tracks pose the character again");
    }

    SDL_DestroyRenderer(renderer);
    SDL_DestroySurface(surface);
    if (failures) {
        std::printf("%d failure(s)\n", failures);
        return 1;
    }
    std::printf("ok: SDL3 characters play state machines like the runtime\n");
    return 0;
}
