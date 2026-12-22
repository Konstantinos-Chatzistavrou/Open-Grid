// Apache-2.0 — OpenGrid 50-Car Authoritative Multiplayer Netcode, Deterministic Rollback Ring Buffer,
// Impaired WAN Channel Simulator (Latency/Jitter/Loss/Reordering), and UE 5.8 Reconciliation Stress Harness.
#pragma once

#include <array>
#include <cstdint>
#include <vector>
#include "rs/authority.hpp"
#include "rs/config.hpp"
#include "rs/sim.hpp"
#include "rs/vehicle.hpp"

namespace rs {

struct NetSnapshot {
    std::uint32_t tick = 0;
    ChassisState chassis{};
    double engine_rpm = 0.0;
    int gear = 2;
    std::uint64_t state_hash = 0;
    DriverInput input{};
    bool valid = false;
};

// Fixed-capacity, zero-allocation deterministic input/snapshot ring buffer (128 ticks = 320 ms @ 400 Hz).
class RollbackBuffer {
public:
    static constexpr std::size_t kCapacity = 128;

    void clear() noexcept;
    void record(std::uint32_t tick, const DriverInput& in, const Simulation& sim) noexcept;
    bool find(std::uint32_t tick, NetSnapshot& out) const noexcept;
    std::uint32_t latest_tick() const noexcept { return latest_tick_; }

private:
    std::array<NetSnapshot, kCapacity> slots_{};
    std::uint32_t latest_tick_ = 0;
};

struct ImpairedNetConfig {
    double base_one_way_ms = 35.0;      // 70 ms RTT typical regional WAN
    double jitter_ms = 18.0;            // +/- 18 ms jitter
    double packet_loss_prob = 0.05;     // 5% packet loss burst stress
    double reorder_prob = 0.08;         // 8% out-of-order UDP delivery
    std::uint64_t seed = 0x0500C0DEULL;
};

struct NetInputPacket {
    std::uint32_t tick = 0;
    std::uint16_t car_id = 0;
    DriverInput input{};
    double deliver_time_s = 0.0;
};

// Deterministic WAN network impairment simulator (latency, jitter, packet loss, reordering).
class ImpairedNetChannel {
public:
    explicit ImpairedNetChannel(ImpairedNetConfig cfg = {});

    void send(std::uint32_t tick, std::uint16_t car_id, const DriverInput& in, double now_s);
    std::vector<NetInputPacket> poll_delivered(double now_s);

    int sent_count() const noexcept { return sent_; }
    int dropped_count() const noexcept { return dropped_; }
    int reordered_count() const noexcept { return reordered_; }

private:
    double next_u01() noexcept;

    ImpairedNetConfig cfg_;
    std::uint64_t rng_state_ = 0;
    double last_deliver_s_ = 0.0;
    int sent_ = 0;
    int dropped_ = 0;
    int reordered_ = 0;
    std::vector<NetInputPacket> in_flight_;
};

struct Lobby50StressReport {
    int car_count = 50;
    int ticks_simulated = 0;
    double server_wall_ms = 0.0;
    double us_per_car_tick = 0.0;
    double max_client_reconciled_error_m = 0.0;
    double mean_client_reconciled_error_m = 0.0;
    double max_ue5_blend_cm = 0.0;
    int rollbacks_executed = 0;
    int packets_sent = 0;
    int packets_dropped = 0;
    int packets_reordered = 0;
    int snaps_triggered = 0;
    bool speed_tamper_caught = false;
    bool invalid_input_rejected = false;
    bool passed = false;
};

// Runs a full 50-car authoritative server + client prediction/rollback + UE5 reconciliation + anti-cheat stress test.
Lobby50StressReport run_lobby50_netcode_stress(const CarConfig& cfg,
                                               const ImpairedNetConfig& net_cfg = {},
                                               int num_cars = 50,
                                               int ticks = 160);

}  // namespace rs
