// MHD space-weather model (blueprint §4, Layer B).
// Analytical MHD relations driven by live NOAA data. This is NOT a full
// numerical MHD solver (NOAA's SWMF does that).

const MU0 = 4e-7 * Math.PI; // vacuum permeability, H/m
const M_P = 1.67262192e-27; // proton mass, kg

/** Alfvén speed v_A = |B| / sqrt(mu0 * rho), rho = n_p * m_p. Returns km/s. */
export function alfvenSpeedKms(btNt: number, densityCm3: number): number | null {
  if (!(btNt > 0) || !(densityCm3 > 0)) return null;
  const B = btNt * 1e-9; // tesla
  const rho = densityCm3 * 1e6 * M_P; // kg/m^3
  return B / Math.sqrt(MU0 * rho) / 1000;
}

/**
 * Newell coupling dPhi/dt = v^(4/3) * B_T^(2/3) * sin^(8/3)(theta_c / 2)
 * with B_T = sqrt(By^2 + Bz^2), theta_c = atan2(By, Bz).
 * Inputs in km/s and nT (the usual convention); result in those mixed units.
 */
export function newellCoupling(vKms: number, byNt: number, bzNt: number): number | null {
  if (!(vKms > 0) || !Number.isFinite(byNt) || !Number.isFinite(bzNt)) return null;
  const bT = Math.sqrt(byNt * byNt + bzNt * bzNt);
  const theta = Math.atan2(byNt, bzNt);
  const s = Math.abs(Math.sin(theta / 2));
  return Math.pow(vKms, 4 / 3) * Math.pow(bT, 2 / 3) * Math.pow(s, 8 / 3);
}

/**
 * Phase-scintillation (sigma-phi) risk PROXY from OVATION aurora intensity.
 * Thresholds are a documented heuristic, not a measurement:
 *   < 10  -> LOW, 10-30 -> ELEVATED, > 30 -> HIGH
 * Kp >= 7 lifts LOW to ELEVATED (storm-time oval expansion).
 */
export function sigmaPhiRisk(auroraMax: number, kp: number | null): "LOW" | "ELEVATED" | "HIGH" {
  let risk: "LOW" | "ELEVATED" | "HIGH" = auroraMax > 30 ? "HIGH" : auroraMax >= 10 ? "ELEVATED" : "LOW";
  if (risk === "LOW" && kp !== null && kp >= 7) risk = "ELEVATED";
  return risk;
}
