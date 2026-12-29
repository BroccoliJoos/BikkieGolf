// Temporary stand-in used only while js/golfer.js is missing: a jolly orange blob.
WP.golfer = {
  create(id, opts) {
    const group = new THREE.Group(), body = new THREE.Group(), colors = WP.config.classes[id];
    const mat = c => new THREE.MeshToonMaterial({ color: c });
    const blob = new THREE.Mesh(new THREE.CapsuleGeometry(0.26, 1.1, 6, 16), mat(colors.color));
    blob.position.y = 0.82; blob.castShadow = true;
    const eye = z => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 8), mat('#1d2b4f')); m.position.set(0.23, 1.35, z); return m; };
    const club = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 1.1, 6), mat('#1d2b4f'));
    const pivot = new THREE.Group(); pivot.position.set(0.2, 0.95, 0); club.position.set(0.31, -0.45, 0); club.rotation.z = 0.6; pivot.add(club);
    body.add(blob, eye(-0.09), eye(0.09), pivot); body.position.x = -0.85; group.add(body);
    let t = 0, left = 0, bites = 0, done = null, hop = 0, back = 0;
    return {
      group,
      headPos(v) { return group.localToWorld(v.set(-0.6, 1.3, 0)); },
      setPose(name, v) {
        if (name === 'backswing') back = v;
        const a = name === 'backswing' ? v * 2 : name === 'downswing' ? back * 2 * (1 - v) : name === 'follow' ? -back * 2.2 * v : 0;
        pivot.rotation.x = a; body.rotation.y = a * 0.25;
      },
      play(name, onDone) { left = 1.3; bites = name === 'eat' ? 3 : 0; hop = name === 'celebrate' ? 1 : 0; done = onDone; if (hop) left = 2; },
      setClub() {}, setPutting() {}, setJiggle() {},
      update(dt) {
        t += dt;
        const squash = Math.sin(t * 3) * 0.02 + (bites ? Math.sin(t * 22) * 0.05 : 0);
        body.scale.set(1 - squash, 1 + squash, 1 - squash);
        body.position.y = hop && left > 0 ? Math.abs(Math.sin(t * 8)) * 0.35 : 0;
        if (left <= 0) return;
        left -= dt;
        if (bites && left < bites * 0.38) { bites--; if (opts && opts.onBite) opts.onBite(this.headPos(new THREE.Vector3())); }
        if (left <= 0 && done) { const f = done; done = null; f(); }
      },
      dispose() {}
    };
  }
};
