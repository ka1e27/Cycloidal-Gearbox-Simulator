# How the Cycloidal Gearbox Simulator Works

This page explains the model in plain language. For the exact formulas and validation numbers see `docs/SPEC.md` and the reference script.

## What is being calculated

A pin-type cycloidal gearbox has:

- A fixed ring of outer pins (or an integral toothed ring).
- One or two cycloidal discs that wobble inside the ring, driven by an eccentric.
- Inner pins that take the slow output rotation from holes in the disc.

The app estimates contact stresses, pin forces, bending, ligaments, bearing loads, and (optionally) backlash from manufacturing tolerances. It then rates each check green / amber / red and names the governing failure mode.

## Core force model

1. The disc profile is generated exactly (pin-centre epitrochoid offset by the pin radius) and its local curvature is computed.
2. For each input angle the loaded outer pins are those with a positive moment arm about the pitch point. Forces are proportional to that arm (rigid, zero-clearance baseline).
3. Hertz line-contact pressure is calculated at each loaded pin using the real local curvature.
4. Inner pins use a simple sine-law distribution. With two discs (180° apart) each disc presses the half of the inner
   pins that carries its torque, in opposite directions. For bending, the inner standoffs are beams fixed at the output
   face and tied at their far ends by a floating ring (the default support).
5. The eccentric-bearing load is the vector sum of all pin forces on the disc.
6. Everything is scaled by design torque, a load-concentration factor `Kc` (default 2 for water-jet tolerances), and disc share (0.55 for two discs).

The engine reproduces the reference Python implementation (the parity tests agree to 1e-6) and the published SPEC
validation cases within ±2 %.

## Important limitations

- **Load sharing** is idealised then multiplied by `Kc`. Real sharing depends on tolerances, elasticity and run-in. The optional tolerance model tries to capture more of this with Monte-Carlo gaps and springs.
- Contact-fatigue limits (especially for aluminium) are engineering judgment; data is sparse. Treat results near the life limit as marginal.
- Polymer parts get extra warnings: creep, heat softening (PLA near 60 °C), print anisotropy.
- Friction, wear, thermal effects, disc tilt and dynamic impact are not modelled.
- Arm torques use simplified worst-case poses and lumped masses. Replace the defaults with your CAD numbers.

## Materials and constructions

- Discs and pins: steels (1018, 4140), aluminium (6061-T6, 7075-T6), machined plastics (acetal / Delrin, PEEK, nylon,
  HDPE, UHMW-PE, G10/FR4) and 3D-printed plastics (PETG, PLA, ABS, ASA, PC, nylon, Formlabs resins). Every value is
  editable; check your supplier's data.
- Outer pins: steel bolt + bushing, solid pin, shoulder bolt, standoff, or an integral machined ring.
- Inner pins: steel standoffs or solid pins, with several support models (bolted floating tie ring is the default).

## Design Advisor

Given the loads and materials, the advisor searches housing diameter, eccentricity, pin sizes, disc thickness, number of discs and bearing, optionally with any of those locked. It prefers the smallest housing that keeps every utilisation ≤ the target (default 0.85).

## Using the results

These are screening and exploration numbers. Build and test critical designs, especially printed polymer ones. The Assumptions panel inside the app lists the same caveats in more detail.
