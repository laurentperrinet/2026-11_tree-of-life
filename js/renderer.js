/**
 * Three.js view of the erodible bed, fixed surround and water parcels.
 */
class TerrainRenderer {
    constructor(canvas) {
        this.canvas = canvas;
        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x05070d);
        this.camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 1000);
        TerrainRenderer.placeDefaultCamera(this.camera);
        this.captureTarget = null;
        this.captureCamera = null;
        this.captureBuffer = null;
        this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
        // Cap the pixel ratio at 2: the bed is a dense 25 m disk and the default
        // ratio can make the frame buffer enormous on high-density displays.
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        this.scene.add(new THREE.AmbientLight(0xffffff, 0.65));
        const light = new THREE.DirectionalLight(0xffffff, 0.85);
        light.position.set(20, 40, 20);
        this.scene.add(light);
        this.terrainMesh = null;
        this.biologyMesh = null;
        this.particleMesh = null;
        this.trajectoryMesh = null;
        this.trajectoryHistory = [];
        this.displayMode = TerrainRenderer.DEFAULT_DISPLAY_MODE;
        this.dummy = new THREE.Object3D();
        // Kept as a named handler so dispose() can remove it again.
        this.onResize = () => this.onWindowResize();
        window.addEventListener('resize', this.onResize);
        this.onWindowResize();
    }

    createTerrainMesh(grid, biology) {
        if (this.terrainMesh) {
            this.scene.remove(this.terrainMesh);
            this.terrainMesh.geometry.dispose();
            this.terrainMesh.material.dispose();
        }
        const geometry = new THREE.BufferGeometry();
        const positions = new Float32Array(grid.vertices.length * 3);
        grid.vertices.forEach((point, i) => {
            positions[3 * i] = point.x;
            positions[3 * i + 1] = grid.elevation[i];
            positions[3 * i + 2] = point.z;
        });
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(positions.length), 3));
        geometry.setIndex(grid.triangles.flat());
        geometry.computeVertexNormals();
        this.terrainMesh = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({
            vertexColors: true, side: THREE.DoubleSide, shininess: 25
        }));
        this.scene.add(this.terrainMesh);
        this.updateTerrainColors(grid);
        this.createBiologyMesh(biology);
        this.createTrajectoryMesh(biology);
    }

    createBiologyMesh(biology) {
        if (this.biologyMesh) {
            this.scene.remove(this.biologyMesh);
            this.biologyMesh.geometry.dispose();
            this.biologyMesh.material.dispose();
        }
        const terrain = biology.terrain;
        const count = biology.count;
        const positions = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
            positions[3 * i] = terrain.vertices[i].x;
            positions[3 * i + 1] = terrain.elevation[i] + 0.015;
            positions[3 * i + 2] = terrain.vertices[i].z;
        }
        // The biology overlay is built on the terrain mesh itself: one vertex per
        // erodible vertex and the same triangles, so the two stay in register as
        // the bed erodes.
        const indices = [];
        for (const [a, b, c] of terrain.triangles) {
            if (a < count && b < count && c < count) indices.push(a, b, c);
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        // RGBA colour attribute: the alpha channel carries the per-vertex density,
        // so the overlay blends softly over the bed instead of snapping opaque.
        geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 4), 4));
        geometry.setIndex(indices);
        this.biologyMesh = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({
            vertexColors: true, transparent: true, depthWrite: false,
            side: THREE.DoubleSide, shininess: 25
        }));
        this.scene.add(this.biologyMesh);
        this.updateBiologyMesh(biology);
    }

    createTrajectoryMesh(biology) {
        if (this.trajectoryMesh) {
            this.scene.remove(this.trajectoryMesh);
            this.trajectoryMesh.geometry.dispose();
            this.trajectoryMesh.material.dispose();
        }
        const terrain = biology.terrain;
        const count = biology.count;
        const positions = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
            positions[3 * i] = terrain.vertices[i].x;
            positions[3 * i + 1] = terrain.elevation[i] + 0.02;
            positions[3 * i + 2] = terrain.vertices[i].z;
        }
        // Built on the same triangles as the biology overlay: one vertex per
        // erodible vertex, so the two stay in register as the bed erodes.
        const indices = [];
        for (const [a, b, c] of terrain.triangles) {
            if (a < count && b < count && c < count) indices.push(a, b, c);
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 4), 4));
        geometry.setIndex(indices);
        this.trajectoryMesh = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({
            vertexColors: true, transparent: true, depthWrite: false,
            side: THREE.DoubleSide, shininess: 25
        }));
        this.scene.add(this.trajectoryMesh);
        this.trajectoryHistory = [];
        this.trajectoryMesh.visible = false;
    }

    updateTrajectoryMesh(grid) {
        if (!this.trajectoryMesh) return;
        const geometry = this.trajectoryMesh.geometry;
        const positions = geometry.attributes.position;
        const count = positions.array.length / 3;
        const now = typeof performance !== 'undefined' ? performance.now() / 1000 : 0;
        // Record a slot every interval, keeping the last few seconds only; the
        // slots are dropped once they fall out of the window, so no reset is needed.
        const last = this.trajectoryHistory[this.trajectoryHistory.length - 1];
        if (!last || now - last.time >= TerrainRenderer.TRAJECTORY_HISTORY_INTERVAL) {
            const values = new Float32Array(count);
            for (let i = 0; i < count; i++) {
                values[i] = grid.waterDepth[i] > 0
                    ? grid.waterDepth[i] * Math.hypot(grid.velocityX[i], grid.velocityY[i]) : 0;
            }
            this.trajectoryHistory.push({ time: now, values });
            while (this.trajectoryHistory.length &&
                now - this.trajectoryHistory[0].time > TerrainRenderer.TRAJECTORY_HISTORY_SECONDS) {
                this.trajectoryHistory.shift();
            }
            while (this.trajectoryHistory.length > TerrainRenderer.TRAJECTORY_HISTORY_SLOTS) {
                this.trajectoryHistory.shift();
            }
        }
        // Composite the slots, weighting each by how fresh it is: the past is
        // transparent and the present dominates, so the trail fades behind the flow.
        const composite = new Float32Array(count);
        for (const slot of this.trajectoryHistory) {
            const fade = Math.max(0, 1 - (now - slot.time) / TerrainRenderer.TRAJECTORY_HISTORY_SECONDS);
            if (fade <= 0) continue;
            for (let i = 0; i < count; i++) composite[i] += slot.values[i] * fade;
        }
        let max = 0;
        for (let i = 0; i < count; i++) max = Math.max(max, composite[i]);
        const colors = geometry.attributes.color;
        const color = new THREE.Color();
        for (let i = 0; i < count; i++) {
            positions.array[3 * i + 1] = grid.elevation[i] + 0.02;
            const t = max > 0 ? composite[i] / max : 0;
            // Luminous blue water: brightness and opacity grow with the composite flux.
            color.setHSL(0.6, 0.75, 0.1 + 0.5 * t);
            colors.setXYZW(i, color.r, color.g, color.b, Math.min(1, t * 1.5));
        }
        positions.needsUpdate = true;
        colors.needsUpdate = true;
        geometry.computeVertexNormals();
    }

    updateTerrainMesh(grid, biology) {
        const positions = this.terrainMesh.geometry.attributes.position;
        for (let i = 0; i < grid.elevation.length; i++) positions.array[3 * i + 1] = grid.elevation[i];
        positions.needsUpdate = true;
        this.terrainMesh.geometry.computeVertexNormals();
        this.updateTerrainColors(grid);
        this.biologyMesh.visible = this.displayMode === 'habitat' || this.displayMode === 'Tree of life';
        if (this.biologyMesh.visible) this.updateBiologyMesh(biology);
        this.trajectoryMesh.visible = this.displayMode === 'flux';
        if (this.trajectoryMesh.visible) this.updateTrajectoryMesh(grid);
    }

    updateBiologyMesh(biology) {
        const geometry = this.biologyMesh.geometry;
        const terrain = biology.terrain;
        const positions = geometry.attributes.position;
        for (let i = 0; i < biology.count; i++) {
            positions.array[3 * i + 1] = terrain.elevation[i] + 0.015;
        }
        positions.needsUpdate = true;
        geometry.computeVertexNormals();
        const colors = geometry.attributes.color;
        const normals = geometry.attributes.normal;
        const color = new THREE.Color();
        for (let i = 0; i < biology.count; i++) {
            if (this.displayMode === 'Tree of life') {
                this.treeOfLifeColor(biology, i, normals, color);
            } else {
                this.volcanicColor(biology, i, normals, color);
            }
            // Per-density alpha: sparse colonies stay translucent, dense patches
            // approach full opacity. No fade-out at the disk edge.
            const density = Math.max(
                biology.plants[i], biology.microbeV[i] / 0.3, biology.flow[i] / 0.02);
            const alpha = Math.min(1, density * 1.5);
            colors.setXYZW(i, color.r, color.g, color.b, alpha);
        }
        colors.needsUpdate = true;
    }

    updateTerrainColors(grid) {
        const colors = this.terrainMesh.geometry.attributes.color;
        const material = this.terrainMesh.material;
        material.wireframe = this.displayMode === 'mesh';
        const sandView = this.displayMode === 'sand depth' || this.displayMode === 'Tree of life';
        const brightness = sandView ? 0.6 : material.wireframe ? 0.3 : 1;
        const specular = sandView || material.wireframe ? 0 : 17 / 255;
        material.color.setRGB(brightness, brightness, brightness);
        material.specular.setRGB(specular, specular, specular);
        let max = 0;
        if (this.displayMode === 'flux') {
            for (let i = 0; i < grid.elevation.length; i++) {
                max = Math.max(max, grid.sediment[i]);
            }
        }
        const color = new THREE.Color();
        for (let i = 0; i < grid.elevation.length; i++) {
            if (this.displayMode === 'mesh') {
                color.setRGB(0.55, 0.65, 0.7);
            } else if (i >= grid.erodibleCount) {
                color.setRGB(0, 0, 0);
            } else if (this.displayMode === 'habitat') {
                color.setRGB(0.053, 0.053, 0.055);
            } else if (this.displayMode === 'sand depth' || this.displayMode === 'Tree of life') {
                const depth = (grid.elevation[i] - grid.bedrock[i]) / grid.initialSandDepth;
                this.deepColor(depth / TerrainRenderer.SAND_DEPTH_DISPLAY_MAX, color);
            } else {
                // Flux mode: the bed shows the sediment concentration in a
                // brown gradient, reading as the mud carried by the water.
                const t = max > 0 ? Math.sqrt(grid.sediment[i] / max) : 0;
                color.setRGB(0.13 + 0.55 * t, 0.08 + 0.38 * t, 0.05 + 0.22 * t);
            }
            colors.setXYZ(i, color.r, color.g, color.b);
        }
        colors.needsUpdate = true;
    }

    treeOfLifeColor(biology, i, normals, color) {
        // Composite of the habitat view (sand depth + plants) and the flow view:
        // plant intensity and hue are boosted where water runs, so the overlay
        // brightens along streams while microbes stay confined to calm patches.
        const growth = biology.sand[i] ? biology.plants[i] : 0;
        const ny = normals.getY(i);
        const nx = normals.getX(i);
        const facing = Math.max(0, Math.min(1, 0.5 + 0.9 * (nx * 0.4 + ny - 0.85)));
        const flowBoost = Math.min(1, biology.flow[i] / 0.012);
        const hue = 0.17 + 0.04 * (1 - facing);
        const lightness = 0.035 + 0.45 * growth * (0.4 + 0.6 * flowBoost) * (0.5 + 0.5 * facing);
        color.setHSL(hue, 0.95 * growth * (0.4 + 0.6 * flowBoost), lightness);
        const rock = biology.sand[i] ? 0.018 : 0.035;
        color.r += rock; color.g += rock; color.b += rock * 1.1;
        const habitat = biology.sand[i] * Math.max(0, 1 - biology.flow[i] / 0.04) *
            Math.max(0, 1 - growth / 0.6);
        const density = Math.min(1, Math.max(0, (biology.microbeV[i] - 0.025) / 0.16));
        const amount = density * density * habitat * (0.4 + 0.6 * flowBoost);
        const purple = Math.min(1, biology.microbeV[i] / 0.35);
        color.r += ((0.55 - 0.18 * purple) - color.r) * amount;
        color.g += ((0.30 - 0.18 * purple) - color.g) * amount;
        color.b += ((0.07 + 0.28 * purple) - color.b) * amount;
    }

    volcanicColor(biology, i, normals, color) {
        const growth = biology.sand[i] ? biology.plants[i] : 0;
        const ny = normals.getY(i);
        const nx = normals.getX(i);
        const facing = Math.max(0, Math.min(1, 0.5 + 0.9 * (nx * 0.4 + ny - 0.85)));
        const hue = 0.17 + 0.04 * (1 - facing);
        const lightness = 0.035 + 0.45 * growth * (0.5 + 0.5 * facing);
        color.setHSL(hue, 0.95 * growth, lightness);
        const rock = biology.sand[i] ? 0.018 : 0.035;
        color.r += rock; color.g += rock; color.b += rock * 1.1;
        const habitat = biology.sand[i] * Math.max(0, 1 - biology.flow[i] / 0.04) *
            Math.max(0, 1 - growth / 0.6);
        const density = Math.min(1, Math.max(0, (biology.microbeV[i] - 0.025) / 0.16));
        const amount = density * density * habitat;
        const purple = Math.min(1, biology.microbeV[i] / 0.35);
        color.r += ((0.55 - 0.18 * purple) - color.r) * amount;
        color.g += ((0.30 - 0.18 * purple) - color.g) * amount;
        color.b += ((0.07 + 0.28 * purple) - color.b) * amount;
    }

    // Reversed cmocean "deep": dark for bare bedrock, light for thick sand, so that
    // brightness reads as sand quantity (the bathymetric order made bare banks glow).
    deepColor(t, color) {
        const stops = TerrainRenderer.DEEP;
        const x = (1 - Math.max(0, Math.min(1, t))) * (stops.length - 1);
        const k = Math.min(stops.length - 2, Math.floor(x));
        const f = x - k;
        color.setRGB(stops[k][0] + (stops[k + 1][0] - stops[k][0]) * f,
            stops[k][1] + (stops[k + 1][1] - stops[k][1]) * f,
            stops[k][2] + (stops[k + 1][2] - stops[k][2]) * f);
    }

    updateParticles(physics) {
        if (!this.particleMesh) {
            const geometry = new THREE.SphereGeometry(physics.particleRadius * 0.5, 8, 6);
            geometry.setAttribute('burstProgress', new THREE.InstancedBufferAttribute(
                new Float32Array(physics.particles.length), 1));
            const material = new THREE.MeshPhongMaterial({
                color: 0x567b88, shininess: 12, transparent: true, depthWrite: false
            });
            material.onBeforeCompile = shader => {
                shader.vertexShader = shader.vertexShader.replace('#include <common>',
                    '#include <common>\nattribute float burstProgress;\nvarying float vBurstProgress;');
                shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>',
                    '#include <begin_vertex>\nvBurstProgress = burstProgress;');
                shader.fragmentShader = shader.fragmentShader.replace('#include <common>',
                    '#include <common>\nvarying float vBurstProgress;');
                shader.fragmentShader = shader.fragmentShader.replace('#include <dithering_fragment>', `
                    float rim = pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 2.0);
                    gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1.0),
                        smoothstep(0.0, 0.35, vBurstProgress));
                    gl_FragColor.a *= (1.0 - smoothstep(0.45, 1.0, vBurstProgress)) *
                        mix(1.0, 0.25 + 0.75 * rim, smoothstep(0.35, 0.7, vBurstProgress));
                    #include <dithering_fragment>`);
            };
            this.particleMesh = new THREE.InstancedMesh(
                geometry, material,
                physics.particles.length
            );
            this.particleMesh.frustumCulled = false;
            this.scene.add(this.particleMesh);
        }
        const bursts = this.particleMesh.geometry.attributes.burstProgress;
        physics.particles.forEach((particle, i) => {
            const sample = physics.grid.sample(particle.x, particle.z);
            if (!sample) {
                // A particle outside the mesh is skipped this frame; the physics
                // step re-injects it and the instance matrix stays at its last
                // position, which is harmless for one frame.
                return;
            }
            this.dummy.position.set(particle.x, sample.height + 0.02, particle.z);
            this.dummy.scale.set(1, 0.3, 1);
            this.dummy.updateMatrix();
            this.particleMesh.setMatrixAt(i, this.dummy.matrix);
            bursts.setX(i, particle.burstProgress ?? 0);
        });
        this.particleMesh.instanceMatrix.needsUpdate = true;
        bursts.needsUpdate = true;
    }

    cycleDisplayMode() {
        const modes = ['Tree of life', 'mesh', 'flux', 'sand depth', 'habitat'];
        this.displayMode = modes[(modes.indexOf(this.displayMode) + 1) % modes.length];
    }

    render() {
        this.renderer.render(this.scene, this.camera);
    }

    /**
     * Render the default view (zenith camera, `Tree of life` mode) off screen, whatever
     * the visitor's camera and display mode, and return its pixels.
     *
     * The image size is fixed rather than the window's, so that timelapse frames
     * keep the same size; the visible canvas is left untouched.
     *
     * Args:
     *   grid: TerrainGrid, to recolour the bed if another display mode is shown.
     *   biology: BiologyGrid, idem for the vegetation overlay.
     *   width: Image width (px).
     *   height: Image height (px).
     *
     * Returns:
     *   Uint8ClampedArray of width × height opaque RGBA pixels, top row first.
     */
    captureDefaultView(grid, biology, width, height) {
        if (!this.captureTarget || this.captureTarget.width !== width || this.captureTarget.height !== height) {
            this.captureTarget?.dispose();
            // The default framebuffer is antialiased; a multisampled target (WebGL 2)
            // gives frames the same smooth edges as the screen.
            const Target = this.renderer.capabilities.isWebGL2 && THREE.WebGLMultisampleRenderTarget
                ? THREE.WebGLMultisampleRenderTarget : THREE.WebGLRenderTarget;
            this.captureTarget = new Target(width, height);
            this.captureCamera = new THREE.PerspectiveCamera(55, width / height, 0.1, 1000);
            this.captureBuffer = new Uint8Array(width * height * 4);
        }
        TerrainRenderer.placeDefaultCamera(this.captureCamera);
        this.captureCamera.aspect = width / height;
        this.captureCamera.fov = TerrainRenderer.fieldOfView(this.captureCamera.aspect);
        this.captureCamera.updateProjectionMatrix();

        const mode = this.displayMode;
        const recolour = mode !== TerrainRenderer.DEFAULT_DISPLAY_MODE;
        if (recolour) {
            this.displayMode = TerrainRenderer.DEFAULT_DISPLAY_MODE;
            this.updateTerrainMesh(grid, biology);
        }
        try {
            this.renderer.setRenderTarget(this.captureTarget);
            this.renderer.render(this.scene, this.captureCamera);
            this.renderer.readRenderTargetPixels(this.captureTarget, 0, 0, width, height, this.captureBuffer);
        } finally {
            this.renderer.setRenderTarget(null);
            if (recolour) {
                this.displayMode = mode;
                this.updateTerrainMesh(grid, biology);
            }
        }
        return TerrainRenderer.flipRows(this.captureBuffer, width, height);
    }

    onWindowResize() {
        this.camera.aspect = window.innerWidth / window.innerHeight;
        this.camera.fov = TerrainRenderer.fieldOfView(this.camera.aspect);
        this.camera.updateProjectionMatrix();
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        this.renderer.setSize(window.innerWidth, window.innerHeight);
    }

    dispose() {
        window.removeEventListener('resize', this.onResize);
        this.captureTarget?.dispose();
        this.scene.traverse(object => {
            if (object.geometry) object.geometry.dispose();
            if (object.material) object.material.dispose();
        });
        this.renderer.dispose();
    }
}

TerrainRenderer.DEFAULT_DISPLAY_MODE = 'Tree of life';

// Camera of the page at start-up and of timelapse frames: straight down at the disk.
TerrainRenderer.placeDefaultCamera = camera => {
    camera.position.set(0, 65, 0);
    camera.up.set(0, 0, -1);
    camera.lookAt(0, 0, 0);
};

// Vertical field of view (degrees): 55° when the image is wider than tall, widened
// on portrait images so that the disk still fits horizontally.
TerrainRenderer.fieldOfView = aspect =>
    2 * Math.atan(Math.tan(55 * Math.PI / 360) / Math.min(1, aspect)) * 180 / Math.PI;

// WebGL reads pixels bottom row first; images are stored top row first. Alpha is
// forced to opaque, since transparent parcels blend into it in a render target.
TerrainRenderer.flipRows = (pixels, width, height) => {
    const out = new Uint8ClampedArray(width * height * 4);
    const row = width * 4;
    for (let y = 0; y < height; y++) {
        out.set(pixels.subarray((height - 1 - y) * row, (height - y) * row), y * row);
    }
    for (let i = 3; i < out.length; i += 4) out[i] = 255;
    return out;
};

TerrainRenderer.DEEP = [[0.993, 0.994, 0.8], [0.866, 0.947, 0.73], [0.734, 0.902, 0.676], [0.596, 0.857, 0.645],
    [0.47, 0.806, 0.639], [0.383, 0.747, 0.643], [0.334, 0.684, 0.641], [0.305, 0.62, 0.632], [0.283, 0.556, 0.619],
    [0.264, 0.498, 0.605], [0.248, 0.436, 0.592], [0.242, 0.371, 0.578], [0.251, 0.303, 0.548], [0.255, 0.243, 0.464],
    [0.232, 0.195, 0.36], [0.197, 0.149, 0.262], [0.156, 0.103, 0.173]];
// Sand depth (in multiples of the initial thickness) shown with the lightest colour;
// the initial layer then sits mid-palette and accumulations remain distinguishable.
TerrainRenderer.SAND_DEPTH_DISPLAY_MAX = 2;
// Trajectory memory for the flux view: the water flux is recorded once every
// interval and kept for a few seconds, so the trail behind the flow stays visible.
TerrainRenderer.TRAJECTORY_HISTORY_SECONDS = 3;
TerrainRenderer.TRAJECTORY_HISTORY_SLOTS = 30;
TerrainRenderer.TRAJECTORY_HISTORY_INTERVAL = 0.1;
