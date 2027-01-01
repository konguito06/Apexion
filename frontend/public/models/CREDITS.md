# Model credits

The car drawn in the 3D Track section. The section shows the credit line below next to the view, as CC BY 4.0 requires wherever the model is shown, and About / Methodology will list it too (task 10.4).

| File | Model | Author | Source | Licence |
|---|---|---|---|---|
| `f1-car.glb` | Formula 1 2022 Car | luis.adrian.villagrana, https://sketchfab.com/luis.adrian.villagrana | https://sketchfab.com/3d-models/formula-1-2022-car-65dcd974798f4f03be5cdf4f79e228d8 | CC BY 4.0, http://creativecommons.org/licenses/by/4.0/ (commercial use allowed; the author must be credited) |

Credit line, exactly as the model's licence file gives it:

> This work is based on "Formula 1 2022 Car" (https://sketchfab.com/3d-models/formula-1-2022-car-65dcd974798f4f03be5cdf4f79e228d8) by luis.adrian.villagrana (https://sketchfab.com/luis.adrian.villagrana) licensed under CC-BY-4.0 (http://creativecommons.org/licenses/by/4.0/)

## Changes made for Apexion

CC BY 4.0 asks for changes to be indicated. `f1-car.glb` was made from the author's glTF with `npm run car-model -- <path/to/scene.gltf>` (`frontend/scripts/prepare-car-model.mjs`), which:

- converted it to a single binary glTF (GLB);
- turned it square to its wheels (the source sits about 1° off straight), scaled it to a 3.6 m wheelbase (front axle to rear axle, the 2022 regulation maximum) and put it on the ground, facing +x;
- renamed every node, mesh and material to neutral names (`body`, `floor`, `driver`, `details`, `wheel-front-left`, `body-paint`, `tyre-rubber` and so on);
- re-coloured it: the bodywork is one white material, `body-paint`, which the app paints in each lap's colour; the tyres are dark rubber; the wheel covers are grey with dark marks; the floor stays black;
- split the wheels into four, each under its own node at the wheel's centre, so they can spin and the front ones steer, and moved the wheel nuts and front uprights with them;
- dropped the texture coordinates (the model has no textures), then welded, deduplicated, quantized and meshopt-compressed it (79,914 triangles, 1.3 MB).

The glTF file's `asset.copyright` and `asset.extras` carry the same credit and list of changes.
