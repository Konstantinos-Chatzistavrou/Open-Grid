// Apache-2.0 — OpenGrid 3D Track Surface Engine (Elevation, Banking, Road Crown, Apex Kerbs & ISO 8608 Bumps).
//
// Pure C++20, engine-agnostic: drives headless rs::Simulation (Eau Rouge compression, Paddock Hill drop,
// banked corners, off-camber exits, 4x4 kerb loading) and exports directly to UE 5.8 Landscape Splines.
#pragma once

#include <memory>
#include <string>
#include <vector>
#include "rs/math.hpp"
#include "rs/route.hpp"
#include "rs/sim.hpp"

namespace rs {

struct Track3DSample {
    double s = 0.0;                  // arc-length from start/finish (m)
    double x = 0.0;                  // world X centerline (m)
    double y = 0.0;                  // world Y centerline (m)
    double z = 0.0;                  // world Z elevation centerline (m)
    double heading = 0.0;            // XY tangent heading (rad)
    double grade_rad = 0.0;          // longitudinal slope atan(dz/ds) (rad)
    double bank_rad = 0.0;           // lateral banking angle (rad; + = left side higher)
    double crown_m = 0.02;           // parabolic road drainage crown height at center vs edges (m)
    double width_left = 6.0;         // drivable asphalt half-width left of centerline (m)
    double width_right = 6.0;        // drivable asphalt half-width right of centerline (m)
    double kerb_left_h_m = 0.0;      // left apex/exit kerb peak height (m; 0 = none)
    double kerb_right_h_m = 0.0;     // right apex/exit kerb peak height (m; 0 = none)
    double kerb_width_m = 1.4;       // painted kerb strip width (m)
    double iso_roughness_m = 0.0020; // ISO 8608 Class A/B micro-bump RMS amplitude (m)
    int asphalt_class = 0;           // 0 = AC13_Dense, 1 = SMA13_StoneMastic, 2 = OGFC13_Porous
};

class Track3D {
public:
    static Track3D load(const std::string& json_path);
    static Track3D parse(const std::string& json_text);
    static Track3D from_samples(std::vector<Track3DSample> samples, bool closed = true,
                                std::string name = "Track3D");

    struct Projection {
        double s = 0.0;
        double lateral = 0.0;        // signed lateral offset (+ = left of centerline, m)
        int index = 0;
    };

    Projection project(const Vec3& p, int hint = -1) const;
    Track3DSample sample_at(double s) const;
    Route to_route() const;

    const std::string& name() const noexcept { return name_; }
    const std::vector<Track3DSample>& samples() const noexcept { return samples_; }
    double length() const noexcept { return length_; }
    bool closed() const noexcept { return closed_; }
    double min_z() const noexcept { return min_z_; }
    double max_z() const noexcept { return max_z_; }
    double max_bank_deg() const noexcept { return max_bank_deg_; }
    double max_grade_deg() const noexcept { return max_grade_deg_; }

private:
    std::string name_;
    std::vector<Track3DSample> samples_;
    bool closed_ = true;
    double length_ = 0.0;
    double min_z_ = 0.0;
    double max_z_ = 0.0;
    double max_bank_deg_ = 0.0;
    double max_grade_deg_ = 0.0;
};

// Full 3D elevation + banking + crown + kerb + ISO 8608 bump Ground for rs::Simulation & C-API.
class Track3DGround final : public Ground {
public:
    explicit Track3DGround(std::shared_ptr<const Track3D> track);

    double surface_height_at(double x, double y,
                             double& out_mu,
                             int& out_asphalt_class,
                             bool& out_is_kerb,
                             int* hint_io = nullptr) const;

    WheelContact raycast(const WheelRay& ray) const override;

    const Track3D& track() const noexcept { return *track_; }

private:
    std::shared_ptr<const Track3D> track_;
};

}  // namespace rs
