#include "rs/sim.hpp"

namespace rs {

WheelContact PlaneGround::raycast(const WheelRay& ray) const {
    // Ray-plane intersection: origin + t dir lies on the plane dot(p, n) = 0
    //   t = -dot(origin, n) / dot(dir, n)
    WheelContact c;
    double denom = dot(ray.direction, n_);
    if (denom >= -1e-9) return c;              // parallel or pointing away
    double t = -dot(ray.origin, n_) / denom;
    if (t < 0 || t > ray.length) return c;
    c.hit = true;
    c.distance = t;
    c.point = ray.origin + ray.direction * t;
    c.normal = n_;
    c.surface = surface_;
    return c;
}

WheelContact CurbGround::raycast(const WheelRay& ray) const {
    WheelContact c;
    if (std::abs(ray.direction.z) < 1e-9) return c;
    // Test intersection with upper curb plane z = curb_h_ first, then lower road z = 0
    const double z_top = (ray.origin.x >= curb_x_) ? curb_h_ : 0.0;
    const double t = (z_top - ray.origin.z) / ray.direction.z;
    if (t < 0.0 || t > ray.length) return c;
    c.hit = true;
    c.distance = t;
    c.point = ray.origin + ray.direction * t;
    c.normal = {0, 0, 1};
    c.surface = surface_;
    return c;
}

WheelContact LateralCurbGround::raycast(const WheelRay& ray) const {
    WheelContact c;
    if (std::abs(ray.direction.z) < 1e-9) return c;
    const double z_top = (ray.origin.y >= curb_y_) ? curb_h_ : 0.0;
    const double t = (z_top - ray.origin.z) / ray.direction.z;
    if (t < 0.0 || t > ray.length) return c;
    c.hit = true;
    c.distance = t;
    c.point = ray.origin + ray.direction * t;
    c.normal = {0, 0, 1};
    c.surface = surface_;
    return c;
}

void RigidBody::integrate(const Vec3& f, const Vec3& tau, double dt) {
    ChassisState& s = state;
    s.velocity += f * (dt / mass);
    // Angular: Euler's equations in body axes with symmetric inertia tensor (Ixx, Iyy, Izz, optional off-diagonal Ixz):
    //   I dw/dt = tau - w x (I w),  where I = [[Ixx, 0, -Ixz], [0, Iyy, 0], [-Ixz, 0, Izz]].
    // RK4 for gyroscopic coupling; when inertia_xz == 0, reduces bit-for-bit to the diagonal path.
    const Vec3 w0 = s.orientation.inv_rotate(s.angular_velocity);
    const Vec3 t = s.orientation.inv_rotate(tau);
    const bool has_ixz = std::abs(inertia_xz) > 1e-12;
    const double det_xz = has_ixz ? std::max(inertia.x * inertia.z - inertia_xz * inertia_xz, 1e-6) : 1.0;
    auto rate = [&](const Vec3& w) {
        if (!has_ixz) {
            const Vec3 Iw{inertia.x * w.x, inertia.y * w.y, inertia.z * w.z};
            const Vec3 g = cross(w, Iw);
            return Vec3{(t.x - g.x) / inertia.x, (t.y - g.y) / inertia.y, (t.z - g.z) / inertia.z};
        }
        const Vec3 Iw{inertia.x * w.x - inertia_xz * w.z, inertia.y * w.y, -inertia_xz * w.x + inertia.z * w.z};
        const Vec3 g = cross(w, Iw);
        const double rx = t.x - g.x, ry = t.y - g.y, rz = t.z - g.z;
        return Vec3{(inertia.z * rx + inertia_xz * rz) / det_xz,
                    ry / inertia.y,
                    (inertia_xz * rx + inertia.x * rz) / det_xz};
    };
    const Vec3 k1 = rate(w0);
    const Vec3 k2 = rate(w0 + k1 * (0.5 * dt));
    const Vec3 k3 = rate(w0 + k2 * (0.5 * dt));
    const Vec3 k4 = rate(w0 + k3 * dt);
    const Vec3 w1 = w0 + (k1 + k2 * 2.0 + k3 * 2.0 + k4) * (dt / 6.0);
    s.position += s.velocity * dt;
    const Vec3 wm = (w0 + w1) * 0.5;
    const double ang = length(wm) * dt;
    const Quat dq = ang > 1e-12 ? Quat::from_axis_angle(wm, ang) : Quat{};
    s.orientation = (s.orientation * dq).normalized();
    s.angular_velocity = s.orientation.rotate(w1);
}

Simulation::Simulation(const CarConfig& cfg, std::shared_ptr<const Ground> ground)
    : vehicle(cfg), ground_(std::move(ground)) {
    body.mass = cfg.mass;
    body.inertia = {cfg.inertia_xx, cfg.inertia_yy, cfg.inertia_zz};
    body.inertia_xz = cfg.inertia_xz;
    reset();
}

void Simulation::reset(const Vec3& p, double yaw, double forward_speed, int gear) {
    body.state = ChassisState{};
    body.state.orientation = Quat::from_axis_angle({0, 0, 1}, yaw);
    body.state.position = {p.x, p.y, vehicle.config().cg_height};
    body.state.velocity = body.state.orientation.rotate({forward_speed, 0, 0});
    vehicle.reset_motion(forward_speed, gear);
    time = 0;
}

void Simulation::step(const DriverInput& in) {
    vehicle.set_input(in);
    std::array<WheelContact, 4> contacts;
    if (use_footprint_16) {
        auto footprints = vehicle.wheel_footprint_16_rays(body.state);
        for (int i = 0; i < 4; ++i) {
            std::array<WheelContact, 16> sub_hits;
            for (int j = 0; j < 16; ++j) sub_hits[j] = ground_->raycast(footprints[i].rays[j]);
            contacts[i] = Vehicle::resolve_footprint_16(footprints[i], sub_hits, vehicle.config().tire(i).radius);
        }
    } else if (use_contact_patch) {
        auto patches = vehicle.wheel_contact_patch_rays(body.state);
        for (int i = 0; i < 4; ++i) {
            std::array<WheelContact, 3> sub_hits;
            for (int j = 0; j < 3; ++j) sub_hits[j] = ground_->raycast(patches[i].rays[j]);
            contacts[i] = Vehicle::resolve_contact_patch(patches[i], sub_hits, vehicle.config().tire(i).radius);
        }
    } else {
        auto rays = vehicle.wheel_rays(body.state);
        for (int i = 0; i < 4; ++i) contacts[i] = ground_->raycast(rays[i]);
    }
    last = vehicle.update(body.state, contacts, dt);
    body.mass = last.mass_kg;   // burnt fuel & shed damaged parts make the car lighter
    body.inertia = last.effective_inertia;
    body.inertia_xz = last.effective_inertia_xz;
    Vec3 gravity{0, 0, -kGravity * body.mass};
    Vec3 f = last.force + gravity;
    Vec3 v0 = body.state.velocity;
    body.integrate(f, last.torque, dt);
    accel_body_ = body.state.orientation.inv_rotate((body.state.velocity - v0) / dt);
    time += dt;
}

void Simulation::settle(double seconds) {
    DriverInput idle;
    idle.brake = 0.3;
    int n = (int)(seconds / dt);
    for (int i = 0; i < n; ++i) step(idle);
}

Vec3 Simulation::velocity_body() const { return body.state.orientation.inv_rotate(body.state.velocity); }

}  // namespace rs
