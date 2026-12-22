// Apache-2.0 — V5 Multi-Car Physics Islands Broad-Phase Partitioner & Deterministic Multi-Island Executor.
#include "rs/islands.hpp"
#include <algorithm>
#include <bit>
#include <cmath>
#include <memory>
#if !defined(__EMSCRIPTEN__)
#  include <thread>
#endif
#include "rs/det_math.hpp"
#include "rs/math.hpp"

namespace rs {
namespace {

constexpr std::uint64_t kFnvOffset = 14695981039346656037ULL;
constexpr std::uint64_t kFnvPrime = 1099511628211ULL;

void hash_bytes(std::uint64_t& h, const void* ptr, std::size_t n) {
    const auto* p = static_cast<const std::uint8_t*>(ptr);
    for (std::size_t i = 0; i < n; ++i) {
        h ^= p[i];
        h *= kFnvPrime;
    }
}

void hash_double(std::uint64_t& h, double v) {
    // Normalize -0.0 to +0.0 for canonical IEEE-754 bit representation.
    const double canon = (v == 0.0) ? 0.0 : v;
    const std::uint64_t bits = std::bit_cast<std::uint64_t>(canon);
    hash_bytes(h, &bits, sizeof(bits));
}

void hash_vec3(std::uint64_t& h, const Vec3& v) {
    hash_double(h, v.x);
    hash_double(h, v.y);
    hash_double(h, v.z);
}

int dsu_find(std::array<int, kMaxIslandVehicles>& parent, int i) {
    while (parent[i] != i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
    }
    return i;
}

void dsu_union(std::array<int, kMaxIslandVehicles>& parent, int a, int b) {
    const int ra = dsu_find(parent, a);
    const int rb = dsu_find(parent, b);
    if (ra == rb) return;
    // Always attach larger root index to smaller root index for strict canonical determinism.
    if (ra < rb) parent[rb] = ra;
    else parent[ra] = rb;
}

}  // namespace

VehicleAabb compute_vehicle_aabb(const ChassisState& s, double dt, const Vec3& half_extents, double margin_m) {
    // Conservative world-space extent from rotated OBB axes (exact AABB of oriented box).
    const Vec3 ax = s.orientation.rotate({1.0, 0.0, 0.0});
    const Vec3 ay = s.orientation.rotate({0.0, 1.0, 0.0});
    const Vec3 az = s.orientation.rotate({0.0, 0.0, 1.0});
    const double ex = std::abs(ax.x) * half_extents.x + std::abs(ay.x) * half_extents.y + std::abs(az.x) * half_extents.z;
    const double ey = std::abs(ax.y) * half_extents.x + std::abs(ay.y) * half_extents.y + std::abs(az.y) * half_extents.z;
    const double ez = std::abs(ax.z) * half_extents.x + std::abs(ay.z) * half_extents.y + std::abs(az.z) * half_extents.z;
    const double sx = std::abs(s.velocity.x) * dt + margin_m;
    const double sy = std::abs(s.velocity.y) * dt + margin_m;
    const double sz = std::abs(s.velocity.z) * dt + margin_m;
    VehicleAabb box;
    box.min_world = {s.position.x - ex - sx, s.position.y - ey - sy, s.position.z - ez - sz};
    box.max_world = {s.position.x + ex + sx, s.position.y + ey + sy, s.position.z + ez + sz};
    return box;
}

bool aabb_overlaps(const VehicleAabb& a, const VehicleAabb& b) {
    return (a.min_world.x <= b.max_world.x && a.max_world.x >= b.min_world.x) &&
           (a.min_world.y <= b.max_world.y && a.max_world.y >= b.min_world.y) &&
           (a.min_world.z <= b.max_world.z && a.max_world.z >= b.min_world.z);
}

void PhysicsIslandPartitioner::partition(const VehicleAabb* aabbs, int n_vehicles, PhysicsIslandPartition& out) const {
    const int n = std::clamp(n_vehicles, 0, static_cast<int>(kMaxIslandVehicles));
    out.vehicle_count = n;
    out.island_count = 0;
    if (n == 0) return;

    for (int i = 0; i < n; ++i) {
        parent_[i] = i;
        root_to_island_[i] = -1;
    }

    for (int i = 0; i < n; ++i) {
        for (int j = i + 1; j < n; ++j) {
            if (aabb_overlaps(aabbs[i], aabbs[j])) {
                dsu_union(parent_, i, j);
            }
        }
    }

    // Assign deterministic island IDs in ascending order of minimum vehicle index.
    for (int i = 0; i < n; ++i) {
        const int r = dsu_find(parent_, i);
        int id = root_to_island_[r];
        if (id < 0) {
            id = out.island_count++;
            root_to_island_[r] = id;
            out.islands[id] = {0, 0};
        }
        out.vehicle_to_island[i] = id;
        out.islands[id].count++;
    }

    // Prefix sum offsets for contiguous member list.
    int cursor = 0;
    for (int k = 0; k < out.island_count; ++k) {
        out.islands[k].start = cursor;
        write_cursor_[k] = cursor;
        cursor += out.islands[k].count;
    }

    // Fill sorted vehicle indices per island.
    for (int i = 0; i < n; ++i) {
        const int id = out.vehicle_to_island[i];
        out.members[write_cursor_[id]++] = i;
    }
}

void step_physics_islands(Simulation* const* sims,
                          const DriverInput* inputs,
                          int n_vehicles,
                          const PhysicsIslandPartitioner& partitioner,
                          PhysicsIslandPartition& scratch_partition,
                          int parallel_workers) {
    const int n = std::clamp(n_vehicles, 0, static_cast<int>(kMaxIslandVehicles));
    if (n == 0) return;

    std::array<VehicleAabb, kMaxIslandVehicles> aabbs{};
    for (int i = 0; i < n; ++i) {
        aabbs[i] = compute_vehicle_aabb(sims[i]->body.state, sims[i]->dt);
    }
    partitioner.partition(aabbs.data(), n, scratch_partition);

    auto run_island_range = [&](int isl_begin, int isl_end) {
        for (int k = isl_begin; k < isl_end; ++k) {
            const PhysicsIsland& isl = scratch_partition.islands[k];
            for (int m = 0; m < isl.count; ++m) {
                const int vi = scratch_partition.members[isl.start + m];
                sims[vi]->step(inputs[vi]);
            }
        }
    };

#if !defined(__EMSCRIPTEN__)
    const int n_isl = scratch_partition.island_count;
    const int workers = std::clamp(parallel_workers, 1, std::max(1, n_isl));
    if (workers > 1 && n_isl > 1) {
        std::array<std::thread, 16> threads{};
        const int actual_workers = std::min(workers, 16);
        const int base = n_isl / actual_workers;
        const int rem = n_isl % actual_workers;
        int cur = 0;
        for (int t = 0; t < actual_workers; ++t) {
            const int cnt = base + (t < rem ? 1 : 0);
            const int b = cur;
            const int e = cur + cnt;
            cur = e;
            if (t + 1 < actual_workers) {
                threads[t] = std::thread(run_island_range, b, e);
            } else {
                run_island_range(b, e);
            }
        }
        for (int t = 0; t + 1 < actual_workers; ++t) {
            if (threads[t].joinable()) threads[t].join();
        }
        return;
    }
#else
    (void)parallel_workers;
#endif
    run_island_range(0, scratch_partition.island_count);
}

ParityRunSummary run_canonical_parity_scenario(const CarConfig& cfg,
                                               int n_cars,
                                               int n_steps,
                                               int parallel_workers,
                                               double lane_spacing_m) {
    const int n = std::clamp(n_cars, 1, static_cast<int>(kMaxIslandVehicles));
    auto ground = std::make_shared<PlaneGround>(Vec3{0.0, 0.0, 1.0}, 0);
    std::vector<std::unique_ptr<Simulation>> owned;
    owned.reserve(n);
    std::array<Simulation*, kMaxIslandVehicles> ptrs{};
    std::array<DriverInput, kMaxIslandVehicles> inputs{};

    for (int i = 0; i < n; ++i) {
        auto s = std::make_unique<Simulation>(cfg, ground);
        s->dt = 1.0 / 400.0;
        s->reset(Vec3{static_cast<double>(i / 4) * 9.0, static_cast<double>(i % 4) * lane_spacing_m, 0.0},
                 0.0, 22.0, 3);
        ptrs[i] = s.get();
        owned.push_back(std::move(s));
    }

    PhysicsIslandPartitioner partitioner;
    PhysicsIslandPartition part{};

    for (int step = 0; step < n_steps; ++step) {
        const double t = static_cast<double>(step) * (1.0 / 400.0);
        for (int i = 0; i < n; ++i) {
            DriverInput in{};
            in.gear = (t < 0.45) ? 3 : 4;
            in.auto_clutch = true;
            if (t < 0.50) {
                in.throttle = 0.85;
                in.steer = 0.16 * rs::det::sin(2.0 * kPi * 0.75 * t + static_cast<double>(i) * 0.25);
            } else if (t < 0.80) {
                in.throttle = 0.0;
                in.brake = 0.60;
                in.steer = -0.18 * rs::det::sin(2.0 * kPi * 1.0 * t);
            } else {
                in.throttle = 0.55;
                in.steer = 0.08;
            }
            inputs[i] = in;
        }
        step_physics_islands(ptrs.data(), inputs.data(), n, partitioner, part, parallel_workers);
    }

    std::uint64_t h = kFnvOffset;
    for (int i = 0; i < n; ++i) {
        const auto& s = *ptrs[i];
        hash_vec3(h, s.body.state.position);
        hash_vec3(h, s.body.state.velocity);
        hash_double(h, s.body.state.orientation.w);
        hash_double(h, s.body.state.orientation.x);
        hash_double(h, s.body.state.orientation.y);
        hash_double(h, s.body.state.orientation.z);
        hash_vec3(h, s.body.state.angular_velocity);
        hash_double(h, s.last.speed);
        hash_double(h, s.last.yaw_rate);
        for (int w = 0; w < 4; ++w) {
            hash_double(h, s.last.wheels[w].angular_velocity);
            hash_double(h, s.last.wheels[w].load);
        }
    }

    ParityRunSummary out{};
    out.fnv1a_hash = h;
    out.car0_pos = ptrs[0]->body.state.position;
    out.car0_speed = ptrs[0]->last.speed;
    out.car0_yaw_rate = ptrs[0]->last.yaw_rate;
    out.car0_omega_fl = ptrs[0]->last.wheels[FL].angular_velocity;
    out.car0_omega_rl = ptrs[0]->last.wheels[RL].angular_velocity;
    out.last_island_count = part.island_count;
    return out;
}

}  // namespace rs
