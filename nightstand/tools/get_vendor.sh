#!/bin/sh
# Fetches the two libraries the page ships with. Exact versions, no install scripts run.
set -e
cd "$(dirname "$0")/.."; T=$(mktemp -d); mkdir -p vendor
(cd "$T" && npm init -y >/dev/null && npm i --ignore-scripts three@0.187.0 @dimforge/rapier3d-simd-compat@0.21.0)
N="$T/node_modules"
cp "$N/@dimforge/rapier3d-simd-compat/dist/rapier.mjs" "$N/three/build/three.module.js" "$N/three/build/three.core.js" vendor/
sed "s#from 'three'#from './three.module.js'#" "$N/three/examples/jsm/geometries/RoundedBoxGeometry.js" > vendor/RoundedBoxGeometry.js
cp "$N/three/LICENSE" vendor/LICENSE-three; cp "$N/@dimforge/rapier3d-simd-compat/LICENSE" vendor/LICENSE-rapier; rm -rf "$T"
