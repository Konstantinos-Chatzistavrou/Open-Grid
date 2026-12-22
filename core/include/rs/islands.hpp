// Apache-2.0 — V5 Multi-Car Physics Islands Broad-Phase Partitioner & Deterministic Multi-Island Executor.
//
// Partitions active vehicles into disjoint Physics Islands each 400 Hz tick using expanded 3D AABBs
// (zero dynamic heap allocations in the hot tick; fixed capacity up to kMaxIslandVehicles = 64).
// Non-colliding vehicles step in independent islands with zero shared mutable state, guaranteeing
// bit-exact parity between single-thread sequential execution and multi-island parallel execution
// (under -ffp-contract=off / /fp:precise).
#pragma once
#include <array>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <vector>
#include "rs/sim.hpp"

namespace rs {

inline constexpr std::size_t kMaxIslandVehicles = 64;

struct VehicleAabb {
    Vec3 min_world{};
    Vec3 max_world{};
};

struct PhysicsIsland {
    int start = 0;  // offset into PhysicsIslandPartition::members
    int count = 0;  // number of vehicles in this island (>= 1)
};

// Zero-allocation per-tick partition result (fixed inline arrays; never allocates inside step()).
struct PhysicsIslandPartition {
    int vehicle_count = 0;
    int island_count = 0;
    std::array<PhysicsIsland, kMaxIslandVehicles> islands{};
    std::array<int, kMaxIslandVehicles> members{};
    std::array<int, kMaxIslandVehicles> vehicle_to_island{};
};

// Computes an expanded world-space broad-phase AABB for a vehicle (half extents + motion sweep + margin).
VehicleAabb compute_vehicle_aabb(const ChassisState& s, double dt,
                                 const Vec3& half_extents = {2.40, 1.05, 0.85},
                                 double margin_m = 0.65);

bool aabb_overlaps(const VehicleAabb& a, const VehicleAabb& b);

// Zero-allocation broad-phase Union-Find / DSU island partitioner.
// Deterministic: island ordering and member lists are strictly sorted by ascending vehicle index.
class PhysicsIslandPartitioner {
public:
    void partition(const VehicleAabb* aabbs, int n_vehicles, PhysicsIslandPartition& out) const;

private:
    mutable std::array<int, kMaxIslandVehicles> parent_{};
    mutable std::array<int, kMaxIslandVehicles> root_to_island_{};
    mutable std::array<int, kMaxIslandVehicles> write_cursor_{};
};

// Steps a set of N vehicles by one 400 Hz tick across partitioned islands.
// If parallel_workers > 1 and island_count > 1, dispatches independent islands across std::thread workers
// with deterministic per-island ownership (zero shared mutable state -> bit-exact parity with single-thread).
void step_physics_islands(Simulation* const* sims,
                          const DriverInput* inputs,
                          int n_vehicles,
                          const PhysicsIslandPartitioner& partitioner,
                          PhysicsIslandPartition& scratch_partition,
                          int parallel_workers = 1);

// Canonical cross-platform Native <-> WASM bit-exact parity & performance scenario.
// Steps n_cars identical vehicles (initial speed 22 m/s, 400 Hz) for n_steps ticks through PhysicsIslandPartitioner
// and computes a canonical IEEE-754 FNV-1a 64-bit state hash + summary telemetry of car 0.
struct ParityRunSummary {
    std::uint64_t fnv1a_hash = 0;
    Vec3 car0_pos{};
    double car0_speed = 0.0;
    double car0_yaw_rate = 0.0;
    double car0_omega_fl = 0.0;
    double car0_omega_rl = 0.0;
    int last_island_count = 0;
};

ParityRunSummary run_canonical_parity_scenario(const CarConfig& cfg,
                                               int n_cars,
                                               int n_steps,
                                               int parallel_workers = 1,
                                               double lane_spacing_m = 6.0);

}  // namespace rs
