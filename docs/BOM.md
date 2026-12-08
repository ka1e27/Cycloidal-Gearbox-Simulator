# Rough Bill of Materials and Cost Notes

These are order-of-magnitude estimates for a single joint gearbox using the default aluminium-disc + steel-pin construction. Prices are approximate US hobbyist / McMaster / Amazon 2026 levels and exclude shipping, tools and labour. Always check current supplier pricing.

## Typical parts for one joint (example: ~85 mm pin circle, 2 discs)

| Item | Quantity | Approx unit cost | Notes |
|------|----------|------------------|-------|
| 6061-T6 aluminium plate 6.35 mm | 2 discs + 2 housing plates | $8–12 | Water-jet or CNC |
| Outer pins (M3 shoulder bolts or bolts + bushings) | Zp (e.g. 18) | $0.30–0.80 each | Prefer shoulder bolts if available |
| Inner standoffs (M3 × 5 mm OD) | Zw (e.g. 6) | $0.40–0.70 each | Stainless preferred |
| Eccentric bearing (61800 or equivalent) | 1 | $4–8 | Verify C/C0 on datasheet |
| Output / tie-ring plate | 1 | $2–4 | Aluminium |
| Fasteners, washers, Loctite | set | $2–3 | |
| Motor coupling / cam | 1 | $3–6 | |

**Rough total hardware (one joint, metal):** $25–45

## Polymer (3D-printed) version

| Item | Approx cost | Notes |
|------|-------------|-------|
| PETG or PLA filament for discs + housing | $3–6 | 100 % infill recommended |
| Metal pins / bearings / fasteners | $15–25 | Still needed for strength |

Printed versions are much cheaper but have shorter life, more backlash and creep under load. Use the polymer warnings in the app.

## Scaling tips

- Smaller pin circles (J1 / J4) cost less.
- Integral ring eliminates outer pins but needs better machining or careful printing.
- Buying bearings and fasteners in bulk drops the per-joint cost.
- The Design Advisor’s mass estimate can be used as a proxy for material cost (aluminium ~ $0.01–0.02 / g machined, polymers far less).

These numbers are only a starting point. The app does not yet auto-generate a live BOM; this document is a manual reference until that feature is added.
