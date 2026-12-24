import * as THREE from 'three';

export interface GymTextureSet {
  floorGrid: THREE.CanvasTexture;
  blockoutGrid: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  dispose: () => void;
}

/**
 * Generates crisp Unreal Engine-style procedural test-map textures with zero external URLs.
 */
export function createGymTextures(maxAnisotropy: number): GymTextureSet {
  const aniso = Math.max(1, Math.min(maxAnisotropy || 1, 8));

  // 1. Clean UE5 Test Floor Grid (each tile = 4m x 4m with 1m minor & 4m major lines)
  const fc = document.createElement('canvas');
  fc.width = 512;
  fc.height = 512;
  const fctx = fc.getContext('2d');
  if (fctx) {
    // Alternating subtle light-gray / cool-gray matte squares
    fctx.fillStyle = '#c8d0d8';
    fctx.fillRect(0, 0, 512, 512);
    fctx.fillStyle = '#bcc5ce';
    fctx.fillRect(0, 0, 256, 256);
    fctx.fillRect(256, 256, 256, 256);

    // 0.5m fine subdivision lines
    fctx.strokeStyle = 'rgba(71, 85, 105, 0.14)';
    fctx.lineWidth = 1.5;
    for (let i = 0; i <= 8; i++) {
      const p = i * 64;
      fctx.beginPath();
      fctx.moveTo(p, 0);
      fctx.lineTo(p, 512);
      fctx.stroke();
      fctx.beginPath();
      fctx.moveTo(0, p);
      fctx.lineTo(512, p);
      fctx.stroke();
    }

    // 1m meter lines
    fctx.strokeStyle = 'rgba(51, 65, 85, 0.34)';
    fctx.lineWidth = 2.5;
    for (let i = 0; i <= 4; i++) {
      const p = i * 128;
      fctx.beginPath();
      fctx.moveTo(p, 0);
      fctx.lineTo(p, 512);
      fctx.stroke();
      fctx.beginPath();
      fctx.moveTo(0, p);
      fctx.lineTo(512, p);
      fctx.stroke();
    }

    // Crisp outer border (4m major line)
    fctx.strokeStyle = 'rgba(30, 41, 59, 0.62)';
    fctx.lineWidth = 6;
    fctx.strokeRect(0, 0, 512, 512);

    // Subtle meter ticks at corner
    fctx.fillStyle = 'rgba(30, 41, 59, 0.42)';
    fctx.font = '700 22px ui-monospace, SFMono-Regular, monospace';
    fctx.fillText('1m', 14, 30);
  }
  const floorGrid = new THREE.CanvasTexture(fc);
  floorGrid.colorSpace = THREE.SRGBColorSpace;
  floorGrid.wrapS = THREE.RepeatWrapping;
  floorGrid.wrapT = THREE.RepeatWrapping;
  floorGrid.repeat.set(40, 40); // 160m / 40 = 4m per tile -> exact 1m grid squares!
  floorGrid.anisotropy = aniso;

  // 2. Classic Unreal Engine orange/dark-gray blockout grid for the elevated platform
  const bc = document.createElement('canvas');
  bc.width = 256;
  bc.height = 256;
  const bctx = bc.getContext('2d');
  if (bctx) {
    bctx.fillStyle = '#475569';
    bctx.fillRect(0, 0, 256, 256);
    bctx.fillStyle = '#3e4c5e';
    bctx.fillRect(0, 0, 128, 128);
    bctx.fillRect(128, 128, 128, 128);

    bctx.strokeStyle = 'rgba(248, 250, 252, 0.22)';
    bctx.lineWidth = 2;
    for (let i = 0; i <= 4; i++) {
      const p = i * 64;
      bctx.beginPath();
      bctx.moveTo(p, 0);
      bctx.lineTo(p, 256);
      bctx.stroke();
      bctx.beginPath();
      bctx.moveTo(0, p);
      bctx.lineTo(256, p);
      bctx.stroke();
    }

    bctx.strokeStyle = '#f97316';
    bctx.lineWidth = 6;
    bctx.strokeRect(0, 0, 256, 256);
  }
  const blockoutGrid = new THREE.CanvasTexture(bc);
  blockoutGrid.colorSpace = THREE.SRGBColorSpace;
  blockoutGrid.wrapS = THREE.RepeatWrapping;
  blockoutGrid.wrapT = THREE.RepeatWrapping;
  blockoutGrid.repeat.set(2, 2);
  blockoutGrid.anisotropy = aniso;

  // 3. Soft radial contact shadow decal
  const sc = document.createElement('canvas');
  sc.width = 128;
  sc.height = 128;
  const sctx = sc.getContext('2d');
  if (sctx) {
    const grad = sctx.createRadialGradient(64, 64, 6, 64, 64, 62);
    grad.addColorStop(0, 'rgba(15, 23, 42, 0.72)');
    grad.addColorStop(0.5, 'rgba(15, 23, 42, 0.34)');
    grad.addColorStop(1, 'rgba(15, 23, 42, 0)');
    sctx.fillStyle = grad;
    sctx.fillRect(0, 0, 128, 128);
  }
  const contactShadow = new THREE.CanvasTexture(sc);
  contactShadow.colorSpace = THREE.SRGBColorSpace;

  return {
    floorGrid,
    blockoutGrid,
    contactShadow,
    dispose() {
      floorGrid.dispose();
      blockoutGrid.dispose();
      contactShadow.dispose();
    },
  };
}
