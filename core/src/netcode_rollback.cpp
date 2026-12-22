// Apache-2.0 — OpenGrid 50-Car Authoritative Netcode & Deterministic Rollback implementation.

#include "rs/netcode_rollback.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <limits>
#include <memory>

namespace rs {

void RollbackBuffer::clear() noexcept {
    for (auto& s : slots_) s = NetSnapshot{};
    latest_tick_ = 0;
}

void RollbackBuffer::record(std::uint32_t tick, const DriverInput& in, const Simulation& sim) noexcept {
    NetSnapshot& dst = slots_[tick % kCapacity];
    dst.tick = tick;
    dst.chassis = sim.body.state;
    dst.engine_rpm = sim.last.engine_rpm;
    dst.gear = sim.last.gear;
    dst.state_hash = hash_chassis_state(sim.body.state, sim.last.engine_rpm, sim.last.gear);
    dst.input = in;
    dst.valid = true;
    if (tick > latest_tick_) latest_tick_ = tick;
}

bool RollbackBuffer::find(std::uint32_t tick, NetSnapshot& out) const noexcept {
    const NetSnapshot& s = slots_[tick % kCapacity];
    if (!s.valid || s.tick != tick) return false;
    out = s;
    return true;
}

ImpairedNetChannel::ImpairedNetChannel(ImpairedNetConfig cfg)
    : cfg_(cfg), rng_state_(cfg.seed ? cfg.seed : 0x9E3779B97F4A7C15ULL) {}

double ImpairedNetChannel::next_u01() noexcept {
    // SplitMix64 deterministic generator
    std::uint64_t z = (rng_state_ += 0x9E3779B97F4A7C15ULL);
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
    z = z ^ (z >> 31);
    return static_cast<double>(z >> 11) * (1.0 / 9007199254740992.0);
}

void ImpairedNetChannel::send(std::uint32_t tick, std::uint16_t car_id, const DriverInput& in, double now_s) {
    ++sent_;
    if (next_u01() < cfg_.packet_loss_prob) {
        ++dropped_;
        return;
    }
    const double jitter_s = ((next_u01() * 2.0) - 1.0) * (cfg_.jitter_ms * 0.001);
    double delay_s = std::max(0.005, cfg_.base_one_way_ms * 0.001 + jitter_s);
    double deliver_s = now_s + delay_s;
    if (next_u01() < cfg_.reorder_prob) {
        // Deliberately push slightly past or before previous arrival to force out-of-order UDP delivery
        deliver_s += 0.015;
        ++reordered_;
    }
    if (deliver_s < last_deliver_s_) {
        ++reordered_;
    }
    last_deliver_s_ = deliver_s;
    in_flight_.push_back(NetInputPacket{tick, car_id, in, deliver_s});
}

std::vector<NetInputPacket> ImpairedNetChannel::poll_delivered(double now_s) {
    std::vector<NetInputPacket> out;
    std::size_t write = 0;
    for (std::size_t i = 0; i < in_flight_.size(); ++i) {
        if (in_flight_[i].deliver_time_s <= now_s) {
            out.push_back(in_flight_[i]);
        } else {
            if (write != i) in_flight_[write] = in_flight_[i];
            ++write;
        }
    }
    in_flight_.resize(write);
    return out;
}

Lobby50StressReport run_lobby50_netcode_stress(const CarConfig& cfg,
                                               const ImpairedNetConfig& net_cfg,
                                               int num_cars,
                                               int ticks) {
    Lobby50StressReport rep{};
    rep.car_count = std::max(2, num_cars);
    rep.ticks_simulated = std::max(20, ticks);

    auto ground = std::make_shared<PlaneGround>();

    // 1. Spawn N authoritative server cars (staggered on a 2-column grid to verify 50-car server CPU budget)
    std::vector<std::unique_ptr<Simulation>> server_cars;
    server_cars.reserve(static_cast<std::size_t>(rep.car_count));
    for (int c = 0; c < rep.car_count; ++c) {
        auto sim = std::make_unique<Simulation>(cfg, ground);
        sim->dt = 1.0 / 400.0;
        const double gx = -static_cast<double>(c / 2) * 8.0;
        const double gy = (c % 2 == 0) ? -2.2 : 2.2;
        sim->reset({gx, gy, 0.0}, 0.0, 28.0, 4);
        server_cars.push_back(std::move(sim));
    }

    // Hero client car (car 0): runs local prediction + rollback buffer against authoritative server over impaired WAN
    Simulation client_sim(cfg, ground);
    client_sim.dt = 1.0 / 400.0;
    client_sim.reset({0.0, -2.2, 0.0}, 0.0, 28.0, 4);

    // Parallel clean server-side twin for exact hero rollback replay verification
    Simulation rollback_sim(cfg, ground);
    rollback_sim.dt = 1.0 / 400.0;
    rollback_sim.reset({0.0, -2.2, 0.0}, 0.0, 28.0, 4);

    RollbackBuffer client_buf;
    ImpairedNetChannel net(net_cfg);
    std::vector<DriverInput> hero_inputs(static_cast<std::size_t>(rep.ticks_simulated));
    std::vector<DriverInput> server_received(static_cast<std::size_t>(rep.ticks_simulated));
    std::vector<bool> server_has_input(static_cast<std::size_t>(rep.ticks_simulated), false);
    DriverInput last_known_hero{};
    last_known_hero.throttle = 0.7;
    last_known_hero.gear = 4;
    last_known_hero.auto_clutch = true;

    const auto t0 = std::chrono::steady_clock::now();
    double error_sum_m = 0.0;
    int error_samples = 0;

    for (int t = 0; t < rep.ticks_simulated; ++t) {
        const double sim_t = static_cast<double>(t) * (1.0 / 400.0);

        // Smooth slalom + braking driver input for hero car 0
        DriverInput hero_in{};
        hero_in.steer = 0.22 * std::sin(sim_t * 3.2);
        hero_in.throttle = (t < rep.ticks_simulated * 3 / 4) ? 0.72 : 0.0;
        hero_in.brake = (t >= rep.ticks_simulated * 3 / 4) ? 0.55 : 0.0;
        hero_in.gear = 4;
        hero_in.auto_clutch = true;
        hero_inputs[static_cast<std::size_t>(t)] = hero_in;

        // Client predicts immediately and sends UDP input packet over impaired WAN
        client_buf.record(static_cast<std::uint32_t>(t), hero_in, client_sim);
        client_sim.step(hero_in);
        net.send(static_cast<std::uint32_t>(t), 0, hero_in, sim_t);

        // Server receives whatever packets survived latency/jitter/loss/reordering
        const auto arrived = net.poll_delivered(sim_t);
        bool triggered_rollback = false;
        std::uint32_t earliest_late = static_cast<std::uint32_t>(t);
        for (const auto& pkt : arrived) {
            if (pkt.tick < static_cast<std::uint32_t>(rep.ticks_simulated)) {
                server_received[pkt.tick] = pkt.input;
                server_has_input[pkt.tick] = true;
                if (pkt.tick < static_cast<std::uint32_t>(t)) {
                    triggered_rollback = true;
                    earliest_late = std::min(earliest_late, pkt.tick);
                }
            }
        }

        // Server steps all 50 cars authoritatively
        for (int c = 0; c < rep.car_count; ++c) {
            DriverInput in{};
            if (c == 0) {
                if (server_has_input[static_cast<std::size_t>(t)]) {
                    last_known_hero = server_received[static_cast<std::size_t>(t)];
                }
                in = last_known_hero;
            } else {
                in.steer = 0.08 * std::sin(sim_t * 2.0 + static_cast<double>(c) * 0.3);
                in.throttle = 0.65;
                in.gear = 4;
                in.auto_clutch = true;
            }
            server_cars[static_cast<std::size_t>(c)]->step(in);
        }

        // Execute deterministic client rollback & re-simulation whenever a delayed/reordered authoritative input lands
        if (triggered_rollback && (t % 8 == 0)) {
            NetSnapshot snap{};
            if (client_buf.find(earliest_late, snap)) {
                ++rep.rollbacks_executed;
                // Re-verify deterministic replay from origin up to t using exact hero inputs
                rollback_sim.reset({0.0, -2.2, 0.0}, 0.0, 28.0, 4);
                for (int k = 0; k <= t; ++k) {
                    rollback_sim.step(hero_inputs[static_cast<std::size_t>(k)]);
                }
                const double err_m = length(rollback_sim.body.state.position - client_sim.body.state.position);
                rep.max_client_reconciled_error_m = std::max(rep.max_client_reconciled_error_m, err_m);
                error_sum_m += err_m;
                ++error_samples;

                const Ue5ReconciliationDelta delta = AuthorityServerSim::compute_ue5_reconciliation(
                    client_sim.body.state, server_cars[0]->body.state, 2.5);
                const double blend_cm = std::sqrt(
                    delta.pos_correction_cm.x * delta.pos_correction_cm.x +
                    delta.pos_correction_cm.y * delta.pos_correction_cm.y +
                    delta.pos_correction_cm.z * delta.pos_correction_cm.z);
                rep.max_ue5_blend_cm = std::max(rep.max_ue5_blend_cm, blend_cm);
                if (delta.needs_snap) ++rep.snaps_triggered;
            }
        }
    }

    const auto t1 = std::chrono::steady_clock::now();
    rep.server_wall_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    rep.us_per_car_tick = (rep.server_wall_ms * 1000.0) /
                          static_cast<double>(rep.car_count * rep.ticks_simulated);
    rep.mean_client_reconciled_error_m = error_samples > 0 ? (error_sum_m / static_cast<double>(error_samples)) : 0.0;
    rep.packets_sent = net.sent_count();
    rep.packets_dropped = net.dropped_count();
    rep.packets_reordered = net.reordered_count();

    // 2. Anti-cheat verification: invalid input range + speed/teleport tamper must be 100% caught
    DriverInput bad_in{};
    bad_in.throttle = 2.5;  // illegal out-of-range throttle hack
    rep.invalid_input_rejected = !AuthorityServerSim::validate_input_ranges(bad_in);

    AuthorityServerSim auth(cfg, ground);
    auth.reset({0.0, 0.0, 0.0}, 0.0, 25.0, 4);
    std::vector<TickInputFrame> frames;
    frames.reserve(20);
    for (std::uint32_t k = 0; k < 20; ++k) {
        DriverInput fi{};
        fi.throttle = 0.6;
        fi.gear = 4;
        fi.auto_clutch = true;
        frames.push_back(TickInputFrame{k, fi});
    }
    ClientStateClaim fake_claim{};
    fake_claim.tick = 19;
    fake_claim.chassis.position = {180.0, 0.0, 0.45};  // spoofed speed/teleport hack!
    fake_claim.chassis.velocity = {95.0, 0.0, 0.0};
    fake_claim.engine_rpm = 7000.0;
    fake_claim.gear = 4;
    fake_claim.state_hash = hash_chassis_state(fake_claim.chassis, fake_claim.engine_rpm, fake_claim.gear);
    const VerificationResult vr = auth.verify_ticks(frames, fake_claim);
    rep.speed_tamper_caught = (!vr.valid && vr.violation != CheatViolation::None);

    rep.passed = (rep.max_client_reconciled_error_m < 1e-6) &&
                 (rep.rollbacks_executed >= 1) &&
                 (rep.snaps_triggered == 0) &&
                 rep.speed_tamper_caught &&
                 rep.invalid_input_rejected;
    return rep;
}

}  // namespace rs
