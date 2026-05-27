import React from 'react';
import * as THREE from 'three';

export function RetinaScene() {
  const mountRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, mount.clientWidth / mount.clientHeight, 0.1, 100);
    camera.position.set(0, 0.15, 5.6);

    const group = new THREE.Group();
    scene.add(group);

    const retina = new THREE.Mesh(
      new THREE.SphereGeometry(1.42, 96, 96),
      new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#d97035'),
        roughness: 0.54,
        metalness: 0.02,
        transmission: 0.08,
        clearcoat: 0.35,
        clearcoatRoughness: 0.4,
      }),
    );
    retina.scale.set(1.28, 1.28, 0.26);
    group.add(retina);

    const macula = new THREE.Mesh(
      new THREE.SphereGeometry(0.24, 48, 32),
      new THREE.MeshBasicMaterial({ color: '#7f2d2a', transparent: true, opacity: 0.42 }),
    );
    macula.position.set(-0.22, -0.04, 0.37);
    macula.scale.set(1.2, 0.72, 0.1);
    group.add(macula);

    const opticDisc = new THREE.Mesh(
      new THREE.SphereGeometry(0.19, 48, 32),
      new THREE.MeshBasicMaterial({ color: '#ffe2a6', transparent: true, opacity: 0.82 }),
    );
    opticDisc.position.set(0.58, 0.13, 0.42);
    opticDisc.scale.set(0.9, 1.16, 0.08);
    group.add(opticDisc);

    const vesselMaterial = new THREE.LineBasicMaterial({ color: '#7d1f28', transparent: true, opacity: 0.82 });
    const secondaryVesselMaterial = new THREE.LineBasicMaterial({ color: '#b94939', transparent: true, opacity: 0.55 });

    function makeVessel(points: THREE.Vector3[], material: THREE.LineBasicMaterial) {
      const curve = new THREE.CatmullRomCurve3(points);
      const sampled = curve.getPoints(52);
      const geometry = new THREE.BufferGeometry().setFromPoints(sampled);
      const line = new THREE.Line(geometry, material);
      group.add(line);
      return line;
    }

    const vessels: THREE.Line[] = [];
    const starts = [
      [0.52, 0.18], [0.48, 0.08], [0.54, 0.02], [0.45, 0.23], [0.45, -0.05],
    ];
    starts.forEach(([sx, sy], index) => {
      const dir = index % 2 === 0 ? -1 : 1;
      for (let branch = 0; branch < 3; branch++) {
        const spread = (branch - 1) * 0.34;
        const endX = -1.0 + branch * 0.12 + index * 0.05;
        const endY = sy + dir * (0.35 + branch * 0.14) + spread;
        vessels.push(makeVessel([
          new THREE.Vector3(sx, sy, 0.48),
          new THREE.Vector3(0.24 - branch * 0.12, sy + spread * 0.28, 0.5),
          new THREE.Vector3(-0.28 - branch * 0.16, endY * 0.68, 0.48),
          new THREE.Vector3(endX, Math.max(-1.0, Math.min(1.0, endY)), 0.43),
        ], branch === 1 ? vesselMaterial : secondaryVesselMaterial));
      }
    });

    const scanRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.62, 0.011, 12, 160),
      new THREE.MeshBasicMaterial({ color: '#36d6c2', transparent: true, opacity: 0.72 }),
    );
    scanRing.rotation.x = Math.PI / 2;
    scanRing.scale.set(1, 0.72, 1);
    group.add(scanRing);

    const scanLine = new THREE.Mesh(
      new THREE.PlaneGeometry(2.7, 0.018),
      new THREE.MeshBasicMaterial({ color: '#58d8ff', transparent: true, opacity: 0.62, side: THREE.DoubleSide }),
    );
    scanLine.position.z = 0.62;
    group.add(scanLine);

    const particlesGeometry = new THREE.BufferGeometry();
    const particleCount = 90;
    const positions = new Float32Array(particleCount * 3);
    for (let i = 0; i < particleCount; i += 1) {
      const r = 1.2 + Math.random() * 1.65;
      const a = Math.random() * Math.PI * 2;
      positions[i * 3] = Math.cos(a) * r;
      positions[i * 3 + 1] = Math.sin(a) * r * 0.68;
      positions[i * 3 + 2] = -0.18 + Math.random() * 0.9;
    }
    particlesGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const particles = new THREE.Points(
      particlesGeometry,
      new THREE.PointsMaterial({ color: '#7be7dd', size: 0.022, transparent: true, opacity: 0.65 }),
    );
    scene.add(particles);

    scene.add(new THREE.AmbientLight('#dffcff', 1.3));
    const key = new THREE.PointLight('#b9fff2', 18, 8);
    key.position.set(-2.2, 1.8, 3.6);
    scene.add(key);
    const warm = new THREE.PointLight('#ffb57a', 11, 6);
    warm.position.set(1.8, -1.2, 2.6);
    scene.add(warm);

    let frame = 0;
    let raf = 0;
    const animate = () => {
      frame += 0.012;
      group.rotation.y = Math.sin(frame * 0.7) * 0.12;
      group.rotation.x = Math.sin(frame * 0.48) * 0.04;
      scanRing.rotation.z += 0.004;
      scanLine.position.y = Math.sin(frame * 1.8) * 1.04;
      (scanLine.material as THREE.MeshBasicMaterial).opacity = 0.36 + Math.abs(Math.sin(frame * 1.8)) * 0.32;
      particles.rotation.z -= 0.0015;
      vessels.forEach((line, i) => {
        (line.material as THREE.LineBasicMaterial).opacity = (i % 3 === 0 ? 0.58 : 0.38) + Math.sin(frame * 2.2 + i) * 0.06;
      });
      renderer.render(scene, camera);
      raf = window.requestAnimationFrame(animate);
    };
    animate();

    const resize = () => {
      if (!mount) return;
      camera.aspect = mount.clientWidth / mount.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(mount.clientWidth, mount.clientHeight);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(mount);

    return () => {
      window.cancelAnimationFrame(raf);
      observer.disconnect();
      mount.removeChild(renderer.domElement);
      renderer.dispose();
      retina.geometry.dispose();
      retina.material.dispose();
      macula.geometry.dispose();
      macula.material.dispose();
      opticDisc.geometry.dispose();
      opticDisc.material.dispose();
      scanRing.geometry.dispose();
      scanRing.material.dispose();
      scanLine.geometry.dispose();
      scanLine.material.dispose();
      particlesGeometry.dispose();
      (particles.material as THREE.Material).dispose();
      vesselMaterial.dispose();
      secondaryVesselMaterial.dispose();
    };
  }, []);

  return <div className="retina-scene" ref={mountRef} aria-hidden="true" />;
}
