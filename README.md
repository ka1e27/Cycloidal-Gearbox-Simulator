# Cycloidal Gearbox Simulator

**Live site:** https://ka1e27.github.io/Cycloidal-Gearbox-Simulator/

A static web app for sizing and checking pin-type cycloidal gearboxes for a robot arm of 1 to 8
joints (the default is a 5-DOF arm: J1–J4 cycloidal, J5 direct-drive servo). Everything runs in the browser.

New here? The **Start here** bar leads through four steps: describe your arm, see which joints hold,
fix the weak ones, export the parts. **Help** explains the screen, the words and how the gearbox turns.
Try anything: every change can be undone with the arrows at the top or Ctrl+Z.

The app is one screen:

- **Your arm (left):** build the arm joint by joint. Add, remove, reorder or rename joints.
  Each joint is a base yaw, a pitch or a roll, driven by a cycloidal gearbox or a servo. Every
  row says how the joint does: OK, Near limit or Over limit, with the percentage of the limit in use.
- **Big view (centre):**
  - **3D arm:** a model of the arm built from your own numbers, with every gearbox, motor, link and the
    gripper. Drag a joint to turn it, drag the background to look around, and use **Show** to see
    inside the gearboxes. Joints are coloured by their load in this pose against the design torque,
    links by bending moment.
  - **Schematic:** ready pose and worst-case pose.
  - **Disc:** the disc animation and charts.
  - **Summary:** every joint side by side.
- **The selected joint (right):** starts with the answer: is it strong enough, what is its weakest
  point, and which single change would fix it. Below it:
  - Joint & link, and the loads the joint must carry.
  - Gearbox design. Discs and pins can be steel, aluminum, PETG, PLA and more.
  - Checks: contact stresses, pin bending, the walls between the holes, the lobe shape, and the
    load and life of the eccentric bearing.
  - The Design Advisor, which finds the smallest gearbox that passes. You can lock any dimension
    and let it optimize the rest.
  - More tools: motor and recommended gear ratio, tolerances and backlash, disc and charts, the
    minimum-size solver, and DXF export of the disc, plates, cam and pins.

The calculation engine in `src/calc/` reproduces `reference/cycloidal_disc_check.py`. The test
suite checks it against the validation cases in `docs/SPEC.md`.

## Documentation

- [Theory and assumptions](docs/THEORY.md) — how the model works in plain language.
- [Rough BOM and cost notes](docs/BOM.md) — order-of-magnitude parts list and pricing.
- [Full specification](docs/SPEC.md) — exact formulas and validation numbers.

## Development

```bash
npm install
npm run dev      # dev server
npm test         # Vitest
npm run build    # production build in dist/
```

Pushes to `main` deploy to GitHub Pages through `.github/workflows/deploy.yml`.

Results are engineering estimates, not a substitute for testing. See the Assumptions panel in the
app.
