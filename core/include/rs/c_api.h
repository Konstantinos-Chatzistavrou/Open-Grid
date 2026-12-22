/* Apache-2.0 — OpenGrid Flat C99 ABI for Headless Physics, RL Agents, and Zero-GPU Harnesses.
 *
 * Exposes the full 400 Hz C++20 rs_core vehicle simulation (Unified Modal Flexible Ring + 64-bin
 * tread buffer, 4x4 brush patch, 5-node WLF/rim thermals, 4-node thermal brakes, 3D hardpoint
 * kinematics, 4D aero maps, compliant drivetrain, and 112-channel MoTeC i2 Pro .ld/.ldx export)
 * over a flat, POD-only extern "C" boundary with zero heap allocations inside og_sim_step().
 */
#ifndef OPENGRID_RS_C_API_H
#define OPENGRID_RS_C_API_H

#include <stdint.h>

#if defined(_WIN32) || defined(__CYGWIN__)
  #if defined(OPENGRID_CAPI_EXPORTS)
    #define OG_API __declspec(dllexport)
  #elif defined(OPENGRID_CAPI_STATIC)
    #define OG_API
  #else
    #define OG_API __declspec(dllimport)
  #endif
#elif defined(__GNUC__) || defined(__clang__)
  #define OG_API __attribute__((visibility("default")))
#else
  #define OG_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

#define OG_CAPI_ABI_VERSION 1u

typedef struct OgSimHandle OgSimHandle;

typedef struct OgStepInput {
    double steer;           /* -1.0 (full right) .. +1.0 (full left) */
    double throttle;        /* 0.0 .. 1.0 */
    double brake;           /* 0.0 .. 1.0 */
    double clutch;          /* 0.0 (engaged) .. 1.0 (pressed) */
    double handbrake;       /* 0.0 .. 1.0 */
    int32_t gear;           /* -1 = keep current / auto, 0 = R, 1 = N, 2 = 1st, ... */
    int32_t shift_up;       /* 0/1 edge event (used when use_controls != 0) */
    int32_t shift_down;     /* 0/1 edge event (used when use_controls != 0) */
    int32_t use_controls;   /* 0 = direct DriverInput (RL / wheel), 1 = rs::Controls shaping */
    int32_t input_device;   /* 0 = Keyboard, 1 = Gamepad, 2 = Wheel */
    int32_t auto_gearbox;   /* 0/1 */
    int32_t auto_clutch;    /* 0/1 */
} OgStepInput;

typedef struct OgWheelObs {
    int32_t contact;
    int32_t _pad0;
    double load_n;
    double slip_ratio;
    double slip_angle_rad;
    double camber_rad;
    double fx_n;
    double fy_n;
    double mz_nm;
    double pneumatic_trail_m;
    double adhesion_ratio;
    double temp_inner_c;
    double temp_middle_c;
    double temp_outer_c;
    double temp_carcass_c;
    double rim_temp_c;
    double pressure_kpa;
    double wear;
    double kerb_load_ratio;
    double brake_disc_c;
    double brake_skin_c;
    double brake_glaze;
    double belt_torsion_rad;
    double belt_lateral_m;
    double belt_vertical_m;
    double world_x;
    double world_y;
    double world_z;
    double susp_compression_m;
    double susp_vel_mps;
} OgWheelObs;

typedef struct OgTelemetryObs {
    double time_s;
    double pos_x;
    double pos_y;
    double pos_z;
    double yaw_rad;
    double pitch_rad;
    double roll_rad;
    double speed_mps;
    double vx_body_mps;
    double vy_body_mps;
    double yaw_rate_rads;
    double sideslip_rad;
    double ax_mps2;
    double ay_mps2;
    double az_mps2;
    double engine_rpm;
    double engine_max_rpm;
    double throttle_applied;
    double brake_applied;
    double steer_rack_torque_nm;
    double steering_column_torque_nm;
    double front_adhesion_ratio;
    double front_ride_height_m;
    double rear_ride_height_m;
    double aero_df_front_n;
    double aero_df_rear_n;
    double track_s_m;
    double track_length_m;
    double track_e_y_m;
    double track_e_psi_rad;
    double track_half_width_m;
    double curv_lookahead[4];     /* signed curvature (1/m) at +15 m, +35 m, +70 m, +120 m */
    double lap_time_s;
    double last_lap_s;
    double best_lap_s;
    double distance_m;
    double abs_abuse_s;           /* cumulative seconds at brake > 0.95 with ABS active */
    double off_track_s;           /* cumulative seconds with |e_y| > track_half_width */
    double peak_total_g;          /* peak sqrt(ax^2 + ay^2) / g since reset */
    int32_t gear;
    int32_t lap_count;
    int32_t abs_active;
    int32_t tc_active;
    int32_t kerb_hit_count;
    int32_t nan_detected;
    int32_t _pad1;
    int32_t _pad2;
    OgWheelObs wheels[4];         /* 0=FL, 1=FR, 2=RL, 3=RR */
} OgTelemetryObs;

/* Returns OG_CAPI_ABI_VERSION (1). */
OG_API uint32_t og_capi_abi_version(void);

/* Create a headless 400 Hz OpenGrid simulation handle.
 *   car_json_path:      path to data/cars/<car>.json
 *   track_path_or_null: optional route/1 JSON or TUMFTM 4-column CSV track (NULL for skidpad)
 *   skidpad_mode:       non-zero enables painted raised 5 cm kerbs + standing-water puddle ground
 * Returns NULL on error (check og_sim_last_error()). */
OG_API OgSimHandle* og_sim_create(const char* car_json_path,
                                  const char* track_path_or_null,
                                  int32_t skidpad_mode);

/* Destroy a simulation handle (safe on NULL). */
OG_API void og_sim_destroy(OgSimHandle* h);

/* Reset the car at world (x, y) with heading yaw_rad, forward speed_mps, and gear (-1 = auto). */
OG_API int32_t og_sim_reset(OgSimHandle* h,
                            double x,
                            double y,
                            double yaw_rad,
                            double speed_mps,
                            int32_t gear);

/* Reset the car on the loaded track centerline at arc-length s_m (falls back to origin if no track). */
OG_API int32_t og_sim_reset_on_track(OgSimHandle* h,
                                     double s_m,
                                     double speed_mps,
                                     int32_t gear);

/* Advance physics by `substeps` fixed 400 Hz ticks (dt = 1/400 s each; substeps >= 1).
 * Zero dynamic heap allocations when MoTeC recording is disabled.
 * Writes the latest observation snapshot to `out` (if non-NULL). Returns 0 on success. */
OG_API int32_t og_sim_step(OgSimHandle* h,
                           const OgStepInput* in,
                           int32_t substeps,
                           OgTelemetryObs* out);

/* Fill `out` with the current telemetry snapshot without advancing time. Returns 0 on success. */
OG_API int32_t og_sim_observe(const OgSimHandle* h, OgTelemetryObs* out);

/* Set global road water film depth in millimetres (0 = dry, 0.2 = damp, 1.5+ = wet). */
OG_API void og_sim_set_road_water(OgSimHandle* h, double water_mm);

/* Configure ABS / TC / ESC driver assists (0 = off, non-zero = on). */
OG_API void og_sim_set_assists(OgSimHandle* h, int32_t abs_on, int32_t tc_on, int32_t esc_on);

/* Enable and reset the built-in 112-channel MoTeC i2 Pro (.ld / .ldx) session logger. */
OG_API int32_t og_sim_motec_start(OgSimHandle* h,
                                  double sample_rate_hz,
                                  const char* driver,
                                  const char* venue);

/* Write `<base_path>.ld` and `<base_path>.ldx` to disk. Returns 0 on success. */
OG_API int32_t og_sim_motec_write(OgSimHandle* h, const char* base_path);

/* Number of MoTeC rows currently recorded. */
OG_API int32_t og_sim_motec_sample_count(const OgSimHandle* h);

/* Copy up to `max_points` centerline samples into `out_xy_w_flat` as [x, y, width_left, width_right, ...].
 * Returns number of points written (0 if no track is loaded). */
OG_API int32_t og_sim_get_track_points(const OgSimHandle* h,
                                       double* out_xy_w_flat,
                                       int32_t max_points);

/* Last thread-local error message (empty string if none). */
OG_API const char* og_sim_last_error(void);

#ifdef __cplusplus
}
#endif

#endif /* OPENGRID_RS_C_API_H */
