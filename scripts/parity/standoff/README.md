# Inner standoffs tied by a floating ring: derivation and validation

The user's hardware: every inner (output) standoff is **recessed and bolted into the output face**, and on the far side
every standoff is **bolted to one common free-floating tie ring**. The SPEC estimate "tie ring = cantilever ÷ 2" is
replaced by this beam model. The engine implements it in `src/calc/kernel.ts` (`standoffRingSweep`,
`standoffRingUnit`, `ringStandoffMoment`). The inner pin bending check uses it through the gearbox input
`innerPinSupport` (`'ringClamped'` by default, `'ringPinned'` or `'cantilever'`).

## Model

* Each of the Zw pins is an Euler-Bernoulli beam (same EI for all), **fixed at x = 0** (the output face).
  H = discs·L + (discs+1)·gap is where the tie ring sits.
* Disc k (k = 0 first, 1 second) loads the pins at its mid-plane a_k = gap + k(L+gap) + L/2.
* Pin forces at input angle θ (reference sweep θ_i = 2πi/240): the reference sine law of `unit_case()`,
  F_j = 1000·|tq_j| / Σ tq² over the loaded pins (tq_j < 0), acting along u = (cos θ, sin θ), at
  r_j = Rw (cos χ_j, sin χ_j), χ_j = 2πj/Zw − θ/Zc. A second disc is 180° out of phase: its eccentric points along −u,
  so the same sine law with u → −u loads the **complementary** pins (tq_j > 0) with their own forces
  1000·|tq_j| / Σ_{tq>0} tq², pushing them along −u. Both discs then give the output the same torque (+1000 N·mm per
  N·m each), as they must. (The first version of this model put −P_j on the same pins as the first disc; that load
  drives the output backwards, −1000 N·mm per N·m, and underestimated the two-disc bending by a factor of about 1.5 to 1.9.)
* The tie ring is rigid and floating: in the plane it can translate (2 DOF) and rotate about the axis (1 DOF), so
  the tip forces it applies carry **no net force and no net moment about the axis**. The tips either cannot tilt
  (`ringClamped`, ring bolted to every pin) or can (`ringPinned`).

## Closed form (superposition per load)

For one load P at a on a beam fixed at 0, the tip force that would hold the tip still is c·P with

* clamped tip (slope 0): c = a²(3H − 2a)/H³
* pinned tip (slope free): c = a²(3H − a)/(2H³)

The ring removes the rigid-body part of those tip forces (it moves with them instead of resisting them), leaving

    Ft_j = − Σ_k c_k (P_kj − P̄_k − m_k ẑ×r_j),   P̄_k = mean_j P_kj,   m_k = Σ_j (r_j × P_kj)_z / (Zw·Rw²)

(ẑ×r = (−r_y, r_x)). The tip couple is C_j = −Σ_k P_kj a_k²/(2H) − Ft_j·H/2 for the clamped tip and 0 for the pinned
tip. The bending moment along pin j is

    M_j(x) = Ft_j (H − x) + C_j + Σ_{a_k > x} P_kj (a_k − x)

which is piecewise linear in x, so its largest magnitude is at x ∈ {0, a_k, H}. `M_ring_unit` is the maximum of |M_j|
over θ, j and those sections, in N·mm per N·m on one disc share (s = 1, Kc = 1). The check stress is
M_ring_unit · Kc · T_des · s / Z (Z of the standoff or solid pin, as before). Because every force goes as 1/Rw at
fixed lever arms, M_ring_unit = M̂(Zw, Zp, nth, discs, L, gap)/Rw exactly, which the engine caches and the advisor's
coarse search uses.

Sanity limits: equal parallel loads on every pin leave Ft = 0, so the bolted ring gives the textbook fixed-guided
value max(P·a − P·a²/(2H), P·a²/(2H)) and the pinned ring gives the cantilever P·a.

## Validation

| Script | What it does | Result |
|---|---|---|
| `standoff_ring.py` | Lead's first check: closed form vs a penalty-constraint stiffness model (60 elements, loads moved to the nearest node, penalty 1e12); prints cantilever, SPEC ÷2 and ring values for the joints. | one disc within about 1 %; two discs and long pins are outside the penalty model's accuracy (it was already 5 % and 70 % off before the load fix), so the exact FEMs below are the validation |
| `standoff_fem2.py` | Lead's exact-constraint FEM (Lagrange multipliers, nodes at the loads), clamped tip, 5 geometries × 24 angles. | max relative difference 5.5e-10 |
| `standoff_ref.py` | Reference values for the engine tests (240-step sweep, both tips), with FEM spot checks of the clamped tip. | table below |
| `standoff_fem_both.py` | Same FEM with the tip-slope constraint optional, against the vectorized closed form in `../spec_checks.py`, both tips, 6 geometries (Zw 3 to 10, 1 and 2 discs, gap 0 to 1) × 12 angles. | clamped 5.5e-10, pinned 1.2e-9 |

Reference values (Zw 6, L 6.35, gap 0.5, ratio 17; N·mm per N·m, one disc share):

| Case | Rw | clamped | pinned | SPEC cantilever unit (F_in_unit·arm) |
|---|---|---|---|---|
| J2 85 / e1.3, 1 disc | 32.9 | 40.336879 | 55.075355 | 74.468085 |
| J2 85 / e1.6, 2 discs | 32.3 | 83.789835 | 139.221800 | 217.234262 |
| J3 70 / e1.07, 1 disc | 25.86 | 51.317994 | 70.068800 | 94.740913 |
| J1 60 / e0.92, 1 disc | 21.16 | 62.716604 | 85.632286 | 115.784499 |

For the SPEC J2 case (Kc 2, T_des 8.8 N·m, M3 standoff Z = 11.55 mm³) this gives 61 MPa bolted, 84 MPa pinned and
113 MPa cantilever, against the old heuristic 57 MPa. One disc: the bolted ring is 0.54 × the cantilever (the heuristic
assumed 0.5). Two discs: each pin carries one disc's load at a time (the two discs load complementary halves of the
pins, in opposite directions), and the ring spreads it to the other pins: the bolted ring is 0.39 × the cantilever for the
J2 preset (70 MPa at Kc 2, T_des 8.8 N·m, share 0.55; pinned tips 117 MPa).

## Where it is tested

* `src/calc/__tests__/standoff-ring.test.ts`: the table above to 1e-6, clamped ≤ pinned ≤ cantilever unit at every θ
  for 300 random geometries, fast sweep = general closed form at every θ (one load set per disc), exact 1/Rw scaling,
  both discs delivering +1000 N·mm per N·m on disjoint pin sets (odd Zw too), the J2 two-disc value against the old
  "same pins" one, the fixed-guided textbook cases, the check wiring, normalization of old sessions.
* `../spec_checks.py` (`standoff_ring_unit`) is an independent numpy implementation; `../generate_fixture.py` writes
  its unit moments (`u.Mc`, `u.Mp`) and the resulting check into `fixture.json` for every case, and cross-checks it
  against the lead's closed form from `standoff_ring.py` on every 12th case. `parity.test.ts` compares the engine with
  both at 1e-6.

Run (numpy only): `<venv>/Scripts/python scripts/parity/standoff/standoff_ref.py` (~5 s),
`standoff_fem2.py` and `standoff_fem_both.py` (~40 s each).

## Not modeled

Ring and output-plate compliance (both taken as rigid), bolt-joint slip or preload, the threaded bore at the recess,
contact between the pins and the disc holes along their length (each disc is a point load at its mid-thickness),
and load sharing other than the rigid-body sine law (Kc scales it).
