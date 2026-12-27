import * as THREE from 'three';
import type { GymPose } from '../systems/gymKinematics';

/**
 * Stylized anatomical studio mannequin inspired by UE5 Manny / artist drawing figure.
 * Zero boxy blocks, zero blue robot visor!
 *
 * Hierarchy:
 * root -> hips (pelvis) -> spine (waist/lowerSpine) -> chest (upperSpine) -> head
 *   chest -> leftClavicle -> leftShoulder -> leftUpperArm -> leftElbow -> leftForearm -> leftHand
 *   chest -> rightClavicle -> rightShoulder -> rightUpperArm -> rightElbow -> rightForearm -> rightHand
 *   hips  -> leftHip -> leftThigh -> leftKnee -> leftShin -> leftFoot -> leftToe
 *   hips  -> rightHip -> rightThigh -> rightKnee -> rightShin -> rightFoot -> rightToe
 *
 * Local forward is +Z. Rest arm hangs along -Y so shoulder.rotation.x = -PI/2 points straight +Z.
 * Both heel/sole and toe pad rest flush at y = 0.00m.
 */
export interface UeMannequinRig {
  root: THREE.Group;
  hips: THREE.Group; // pelvis
  spine: THREE.Group; // waist / lowerSpine
  chest: THREE.Group; // chest / upperSpine
  head: THREE.Group;

  leftClavicle: THREE.Group;
  leftShoulder: THREE.Group;
  leftUpperArm: THREE.Group;
  leftElbow: THREE.Group;
  leftForearm: THREE.Group;
  leftHand: THREE.Group;

  rightClavicle: THREE.Group;
  rightShoulder: THREE.Group;
  rightUpperArm: THREE.Group;
  rightElbow: THREE.Group;
  rightForearm: THREE.Group;
  rightHand: THREE.Group;

  leftHip: THREE.Group;
  leftThigh: THREE.Group;
  leftKnee: THREE.Group;
  leftShin: THREE.Group;
  leftFoot: THREE.Group;
  leftToe: THREE.Group;

  rightHip: THREE.Group;
  rightThigh: THREE.Group;
  rightKnee: THREE.Group;
  rightShin: THREE.Group;
  rightFoot: THREE.Group;
  rightToe: THREE.Group;

  dispose: () => void;
}

export const FOOT_SOLE_HEIGHT = 0.06; // exact distance from ankle pivot (leftFoot/rightFoot) to bottom of heel/toe mesh
const HIPS_REST_Y = 0.94; // 0.02 socket + 0.44 thigh + 0.42 shin + FOOT_SOLE_HEIGHT(0.06) = 0.94m exact!
const CHEST_REST_Y = 0.16; // chest sits atop waist inside hips (0.11 + 0.16 = 0.27 above hips)

function makeLatheProfile(
  pts: ReadonlyArray<[number, number]>,
  segments = 20
): THREE.LatheGeometry {
  const vecs = pts.map(([r, y]) => new THREE.Vector2(Math.max(0.001, r), y));
  const geo = new THREE.LatheGeometry(vecs, segments);
  geo.computeVertexNormals();
  return geo;
}

export interface MannequinColorOptions {
  bodyColor?: number;
  bodyShadeColor?: number;
  jointColor?: number;
}

export function buildUeMannequin(options?: MannequinColorOptions): UeMannequinRig {
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };

  // Clean studio mannequin palette: matte light/medium gray body + soft dark metallic joints
  const bodyMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: options?.bodyColor ?? 0xc2c8d1,
      roughness: 0.72,
      metalness: 0.05,
    })
  );
  const bodyShadeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: options?.bodyShadeColor ?? 0xaab2be,
      roughness: 0.68,
      metalness: 0.08,
    })
  );
  const jointMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: options?.jointColor ?? 0x3a414c,
      roughness: 0.36,
      metalness: 0.56,
    })
  );

  const makeMesh = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    castShadow = true
  ): THREE.Mesh => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = castShadow;
    m.receiveShadow = true;
    return m;
  };

  // === root ===
  const root = new THREE.Group();
  root.name = 'root';

  // === hips (pelvis — smooth sculpted wedge/trapezoid, zero boxes) ===
  const hips = new THREE.Group();
  hips.name = 'hips';
  hips.position.set(0, HIPS_REST_Y, 0);
  root.add(hips);

  const pelvisGeo = trackGeo(
    makeLatheProfile(
      [
        [0.015, -0.095],
        [0.075, -0.075],
        [0.125, -0.025],
        [0.145, 0.035],
        [0.132, 0.085],
        [0.095, 0.102],
        [0.015, 0.105],
      ],
      20
    )
  );
  const pelvisMesh = makeMesh(pelvisGeo, bodyMat);
  pelvisMesh.scale.set(1.16, 1.0, 0.78);
  hips.add(pelvisMesh);

  // Subtle glute volume on back (-Z) for authentic human silhouette
  const gluteGeo = trackGeo(new THREE.SphereGeometry(0.082, 14, 12));
  for (const side of [-1, 1] as const) {
    const glute = makeMesh(gluteGeo, bodyMat);
    glute.position.set(side * 0.072, -0.01, -0.048);
    glute.scale.set(0.95, 0.92, 0.88);
    hips.add(glute);
  }

  // Dark metallic lumbar articulation ball seated cleanly between pelvis and waist
  const lumbarJointGeo = trackGeo(new THREE.SphereGeometry(0.096, 16, 12));
  const lumbarJoint = makeMesh(lumbarJointGeo, jointMat);
  lumbarJoint.position.set(0, 0.102, 0);
  lumbarJoint.scale.set(1.12, 0.65, 0.8);
  hips.add(lumbarJoint);

  // === spine (waist / lowerSpine — visibly narrower curved abdomen) ===
  const spine = new THREE.Group();
  spine.name = 'spine';
  spine.position.set(0, 0.11, 0);
  hips.add(spine);

  const waistGeo = trackGeo(
    makeLatheProfile(
      [
        [0.015, -0.01],
        [0.102, 0.008],
        [0.112, 0.055],
        [0.106, 0.108],
        [0.122, 0.155],
        [0.015, 0.17],
      ],
      20
    )
  );
  const waistMesh = makeMesh(waistGeo, bodyMat);
  waistMesh.scale.set(1.18, 1.0, 0.78);
  spine.add(waistMesh);

  // Mid-spine dark metallic ball separating waist from ribcage/chest
  const midSpineJointGeo = trackGeo(new THREE.SphereGeometry(0.098, 16, 12));
  const midSpineJoint = makeMesh(midSpineJointGeo, jointMat);
  midSpineJoint.position.set(0, CHEST_REST_Y, 0);
  midSpineJoint.scale.set(1.16, 0.56, 0.82);
  spine.add(midSpineJoint);

  // === chest (upperSpine — subtle sculpted V-taper ribcage, NO cube!) ===
  const chest = new THREE.Group();
  chest.name = 'chest';
  chest.position.set(0, CHEST_REST_Y, 0);
  spine.add(chest);

  const chestGeo = trackGeo(
    makeLatheProfile(
      [
        [0.015, -0.01],
        [0.115, 0.012],
        [0.142, 0.068],
        [0.174, 0.145],
        [0.194, 0.215],
        [0.184, 0.258],
        [0.138, 0.285],
        [0.072, 0.296],
        [0.015, 0.298],
      ],
      24
    )
  );
  const chestMesh = makeMesh(chestGeo, bodyMat);
  chestMesh.scale.set(1.18, 1.0, 0.76);
  chest.add(chestMesh);

  // Subtle pectoral sculpting on front (+Z) and smooth scapulae fullness on back (-Z)
  const pecGeo = trackGeo(new THREE.SphereGeometry(0.088, 14, 12));
  for (const side of [-1, 1] as const) {
    const pec = makeMesh(pecGeo, bodyMat);
    pec.position.set(side * 0.074, 0.175, 0.062);
    pec.scale.set(1.06, 0.78, 0.62);
    chest.add(pec);
  }
  const backSlopeGeo = trackGeo(new THREE.CapsuleGeometry(0.058, 0.11, 8, 12));
  for (const side of [-1, 1] as const) {
    const scapula = makeMesh(backSlopeGeo, bodyMat);
    scapula.position.set(side * 0.078, 0.182, -0.068);
    scapula.scale.set(1.0, 1.0, 0.68);
    scapula.rotation.z = side * -0.14;
    chest.add(scapula);
  }

  // Subtle sternum centerline groove / artist figure orientation mark (no glowing blue tech!)
  const sternumLineGeo = trackGeo(new THREE.CapsuleGeometry(0.008, 0.14, 4, 8));
  const sternumLine = makeMesh(sternumLineGeo, bodyShadeMat, false);
  sternumLine.position.set(0, 0.165, 0.115);
  chest.add(sternumLine);

  // Subtle dark metallic neck base ring + tapered neck tilted slightly forward
  const collarJointGeo = trackGeo(new THREE.SphereGeometry(0.064, 14, 10));
  const collarJoint = makeMesh(collarJointGeo, jointMat);
  collarJoint.position.set(0, 0.295, 0.008);
  collarJoint.scale.set(1.02, 0.65, 0.96);
  chest.add(collarJoint);

  const neckGeo = trackGeo(new THREE.CylinderGeometry(0.047, 0.059, 0.115, 16));
  const neckMesh = makeMesh(neckGeo, bodyMat);
  neckMesh.position.set(0, 0.34, 0.015);
  neckMesh.rotation.x = 0.13; // slight forward anatomical inclination
  chest.add(neckMesh);

  // === head (clean oval artist mannequin head — zero blue visor!) ===
  const head = new THREE.Group();
  head.name = 'head';
  head.position.set(0, 0.388, 0.022);
  chest.add(head);

  const craniumGeo = trackGeo(new THREE.SphereGeometry(0.098, 20, 16));
  const cranium = makeMesh(craniumGeo, bodyMat);
  cranium.position.set(0, 0.118, -0.004);
  cranium.scale.set(0.88, 1.06, 0.98);
  head.add(cranium);

  // Tapered sculpted jaw/chin blending cleanly from cranium
  const jawGeo = trackGeo(new THREE.CapsuleGeometry(0.06, 0.055, 8, 16));
  const jaw = makeMesh(jawGeo, bodyMat);
  jaw.position.set(0, 0.062, 0.02);
  jaw.scale.set(0.92, 0.95, 0.96);
  jaw.rotation.x = 0.14;
  head.add(jaw);

  // Subtle matte studio face centerline & brow line recessed flush inside oval contour
  const browGeo = trackGeo(new THREE.CapsuleGeometry(0.005, 0.068, 4, 8).rotateZ(Math.PI / 2));
  const browLine = makeMesh(browGeo, bodyShadeMat, false);
  browLine.position.set(0, 0.114, 0.08);
  head.add(browLine);

  const faceLineGeo = trackGeo(new THREE.CapsuleGeometry(0.0045, 0.08, 4, 8));
  const faceLine = makeMesh(faceLineGeo, bodyShadeMat, false);
  faceLine.position.set(0, 0.09, 0.08);
  head.add(faceLine);

  // Shared arm geometries (organic tapered cylinders, capsules & spheres)
  const clavBarGeo = trackGeo(new THREE.CapsuleGeometry(0.032, 0.11, 6, 12).rotateZ(Math.PI / 2));
  const shoulderBallGeo = trackGeo(new THREE.SphereGeometry(0.054, 16, 12));
  const deltoidGeo = trackGeo(new THREE.CapsuleGeometry(0.052, 0.045, 8, 14));
  const upperArmGeo = trackGeo(new THREE.CylinderGeometry(0.05, 0.039, 0.25, 16));
  const bicepGeo = trackGeo(new THREE.SphereGeometry(0.043, 12, 10));
  const elbowBallGeo = trackGeo(new THREE.SphereGeometry(0.038, 14, 10));
  const forearmGeo = trackGeo(new THREE.CylinderGeometry(0.041, 0.028, 0.24, 16));
  const wristBallGeo = trackGeo(new THREE.SphereGeometry(0.026, 12, 10));
  const palmGeo = trackGeo(new THREE.CapsuleGeometry(0.034, 0.048, 8, 12));
  const thumbGeo = trackGeo(new THREE.CapsuleGeometry(0.014, 0.032, 6, 8));

  const buildArm = (side: 1 | -1, prefix: 'left' | 'right') => {
    // Clavicle emerging from sternum top; shoulder sits cleanly INSIDE upper torso edge (x = ±0.195 vs ±0.228 rim)
    const clavicle = new THREE.Group();
    clavicle.name = `${prefix}Clavicle`;
    clavicle.position.set(side * 0.052, 0.236, 0.018);
    chest.add(clavicle);

    const clavMesh = makeMesh(clavBarGeo, bodyMat);
    clavMesh.position.set(side * 0.068, 0.004, -0.008);
    clavMesh.rotation.y = side * -0.14;
    clavicle.add(clavMesh);

    const shoulder = new THREE.Group();
    shoulder.name = `${prefix}Shoulder`;
    shoulder.position.set(side * 0.132, -0.008, -0.01); // world local X = ±0.184m seamlessly inside chest rim!
    clavicle.add(shoulder);

    const shoulderBall = makeMesh(shoulderBallGeo, jointMat);
    shoulder.add(shoulderBall);

    const upperArm = new THREE.Group();
    upperArm.name = `${prefix}UpperArm`;
    shoulder.add(upperArm);

    const deltoid = makeMesh(deltoidGeo, bodyMat);
    deltoid.position.set(side * 0.006, -0.014, 0);
    deltoid.scale.set(0.98, 1.06, 1.06);
    upperArm.add(deltoid);

    const upperMesh = makeMesh(upperArmGeo, bodyMat);
    upperMesh.position.set(0, -0.155, 0);
    upperMesh.scale.set(0.94, 1.0, 1.06);
    upperArm.add(upperMesh);

    const bicep = makeMesh(bicepGeo, bodyMat);
    bicep.position.set(0, -0.15, 0.014);
    bicep.scale.set(0.84, 1.38, 0.88);
    upperArm.add(bicep);

    const elbow = new THREE.Group();
    elbow.name = `${prefix}Elbow`;
    elbow.position.set(0, -0.3, 0);
    upperArm.add(elbow);

    const elbowBall = makeMesh(elbowBallGeo, jointMat);
    elbow.add(elbowBall);

    const forearm = new THREE.Group();
    forearm.name = `${prefix}Forearm`;
    elbow.add(forearm);

    const forearmMesh = makeMesh(forearmGeo, bodyMat);
    forearmMesh.position.set(0, -0.138, 0);
    forearmMesh.scale.set(0.94, 1.0, 1.04);
    forearm.add(forearmMesh);

    const hand = new THREE.Group();
    hand.name = `${prefix}Hand`;
    hand.position.set(0, -0.275, 0);
    forearm.add(hand);

    const wristBall = makeMesh(wristBallGeo, jointMat);
    hand.add(wristBall);

    const palm = makeMesh(palmGeo, bodyMat);
    palm.position.set(0, -0.055, 0.004);
    palm.scale.set(0.66, 1.0, 1.08);
    hand.add(palm);

    const thumb = makeMesh(thumbGeo, bodyMat);
    thumb.position.set(side * -0.016, -0.044, 0.036);
    thumb.rotation.x = 0.45;
    thumb.rotation.z = side * 0.25;
    hand.add(thumb);

    return { clavicle, shoulder, upperArm, elbow, forearm, hand };
  };

  const leftArm = buildArm(1, 'left');
  const rightArm = buildArm(-1, 'right');

  // Shared leg geometries (full upper thigh, sculpted calf, slim ankle, 2-part articulated foot+toe!)
  const hipBallGeo = trackGeo(new THREE.SphereGeometry(0.06, 16, 12));
  const thighGeo = trackGeo(
    makeLatheProfile(
      [
        [0.015, -0.4],
        [0.049, -0.385],
        [0.058, -0.26],
        [0.074, -0.11],
        [0.082, -0.02],
        [0.015, 0.01],
      ],
      18
    )
  );
  const kneeBallGeo = trackGeo(new THREE.SphereGeometry(0.046, 14, 12));
  const patellaGeo = trackGeo(new THREE.SphereGeometry(0.032, 12, 10));
  const shinGeo = trackGeo(
    makeLatheProfile(
      [
        [0.015, -0.385],
        [0.033, -0.37],
        [0.041, -0.26],
        [0.056, -0.135],
        [0.052, -0.055],
        [0.044, -0.01],
        [0.015, 0.005],
      ],
      18
    )
  );
  const calfGeo = trackGeo(new THREE.SphereGeometry(0.047, 14, 10));
  const ankleBallGeo = trackGeo(new THREE.SphereGeometry(0.036, 14, 10));
  // 2-part foot: heel/plantar segment + pivoting forefoot/toe pad (bottom flush at y = -0.06!)
  const heelGeo = trackGeo(new THREE.CapsuleGeometry(0.038, 0.08, 8, 12).rotateX(Math.PI / 2));
  const toePadGeo = trackGeo(new THREE.CapsuleGeometry(0.031, 0.042, 8, 12).rotateX(Math.PI / 2));

  const buildLeg = (side: 1 | -1, prefix: 'left' | 'right') => {
    const hip = new THREE.Group();
    hip.name = `${prefix}Hip`;
    hip.position.set(side * 0.105, -0.02, 0);
    hips.add(hip);

    const hipBall = makeMesh(hipBallGeo, jointMat);
    hip.add(hipBall);

    const thigh = new THREE.Group();
    thigh.name = `${prefix}Thigh`;
    hip.add(thigh);

    const thighMesh = makeMesh(thighGeo, bodyMat);
    thighMesh.position.set(0, -0.02, 0);
    thighMesh.scale.set(0.96, 1.0, 1.08);
    thigh.add(thighMesh);

    const knee = new THREE.Group();
    knee.name = `${prefix}Knee`;
    knee.position.set(0, -0.44, 0);
    thigh.add(knee);

    const kneeBall = makeMesh(kneeBallGeo, jointMat);
    knee.add(kneeBall);

    const patella = makeMesh(patellaGeo, bodyMat);
    patella.position.set(0, 0.006, 0.028);
    patella.scale.set(0.9, 1.05, 0.62);
    knee.add(patella);

    const shin = new THREE.Group();
    shin.name = `${prefix}Shin`;
    knee.add(shin);

    const shinMesh = makeMesh(shinGeo, bodyMat);
    shinMesh.position.set(0, -0.015, 0);
    shinMesh.scale.set(0.94, 1.0, 1.05);
    shin.add(shinMesh);

    const calf = makeMesh(calfGeo, bodyMat);
    calf.position.set(0, -0.145, -0.018);
    calf.scale.set(0.94, 1.48, 0.92);
    shin.add(calf);

    const foot = new THREE.Group();
    foot.name = `${prefix}Foot`;
    foot.position.set(0, -0.42, 0);
    shin.add(foot);

    const ankleBall = makeMesh(ankleBallGeo, jointMat);
    foot.add(ankleBall);

    // Heel + midfoot arch bottom flush at y = -0.06 (-0.032 - 0.038*0.737 = -0.060!)
    const heelMesh = makeMesh(heelGeo, bodyMat);
    heelMesh.position.set(0, -0.032, 0.022);
    heelMesh.scale.set(1.16, 0.74, 1.02);
    foot.add(heelMesh);

    // Toe / metatarsal pivot at ball of foot (z = +0.094) for push-off bend
    const toe = new THREE.Group();
    toe.name = `${prefix}Toe`;
    toe.position.set(0, -0.038, 0.094);
    foot.add(toe);

    const toeMesh = makeMesh(toePadGeo, bodyShadeMat);
    toeMesh.position.set(0, -0.002, 0.036); // bottom sits flush at -0.038 - 0.002 - 0.020 = -0.060!
    toeMesh.scale.set(1.24, 0.64, 1.02);
    toe.add(toeMesh);

    return { hip, thigh, knee, shin, foot, toe };
  };

  const leftLeg = buildLeg(1, 'left');
  const rightLeg = buildLeg(-1, 'right');

  return {
    root,
    hips,
    spine,
    chest,
    head,
    leftClavicle: leftArm.clavicle,
    leftShoulder: leftArm.shoulder,
    leftUpperArm: leftArm.upperArm,
    leftElbow: leftArm.elbow,
    leftForearm: leftArm.forearm,
    leftHand: leftArm.hand,
    rightClavicle: rightArm.clavicle,
    rightShoulder: rightArm.shoulder,
    rightUpperArm: rightArm.upperArm,
    rightElbow: rightArm.elbow,
    rightForearm: rightArm.forearm,
    rightHand: rightArm.hand,
    leftHip: leftLeg.hip,
    leftThigh: leftLeg.thigh,
    leftKnee: leftLeg.knee,
    leftShin: leftLeg.shin,
    leftFoot: leftLeg.foot,
    leftToe: leftLeg.toe,
    rightHip: rightLeg.hip,
    rightThigh: rightLeg.thigh,
    rightKnee: rightLeg.knee,
    rightShin: rightLeg.shin,
    rightFoot: rightLeg.foot,
    rightToe: rightLeg.toe,
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}

/**
 * Applies a computed GymPose onto the full anatomical mannequin pivots (zero GC).
 */
export function applyUeMannequinPose(rig: UeMannequinRig, pose: GymPose): void {
  rig.hips.position.x = pose.hipsX;
  rig.hips.position.y = HIPS_REST_Y + pose.hipsY;
  rig.hips.position.z = pose.hipsZ;
  rig.hips.rotation.set(pose.hipsPitch, pose.hipsYaw, pose.hipsRoll);

  rig.spine.rotation.set(pose.spinePitch, pose.spineYaw, pose.spineRoll);
  rig.chest.position.y = CHEST_REST_Y + pose.chestLift;
  rig.chest.rotation.set(pose.chestPitch, pose.chestYaw, pose.chestRoll);
  rig.head.rotation.set(pose.headPitch, pose.headYaw, pose.headRoll);

  rig.leftClavicle.rotation.set(0, 0, pose.leftClavicleZ);
  rig.leftShoulder.position.z = -0.012 + pose.leftShoulderPushZ;
  rig.leftShoulder.rotation.set(pose.leftShoulderX, pose.leftShoulderY, pose.leftShoulderZ);
  rig.leftElbow.rotation.set(pose.leftElbowX, 0, 0);
  rig.leftHand.rotation.set(pose.leftHandX, 0, 0);

  rig.rightClavicle.rotation.set(0, 0, pose.rightClavicleZ);
  rig.rightShoulder.position.z = -0.012 + pose.rightShoulderPushZ;
  rig.rightShoulder.rotation.set(pose.rightShoulderX, pose.rightShoulderY, pose.rightShoulderZ);
  rig.rightElbow.rotation.set(pose.rightElbowX, 0, 0);
  rig.rightHand.rotation.set(pose.rightHandX, 0, 0);

  // Leg flexion signs (X axis, +Z forward): kneeX > 0 bends shin backward;
  // hipY rotates thigh externally/internally for open-hip roundhouse sweeps;
  // footX < 0 lifts toes (heel strike), footX > 0 points instep/toes (sweep/push-off);
  // footZ aligns striking edge/instep; toeX < 0 bends toes upward during push-off.
  rig.leftHip.rotation.set(pose.leftHipX, pose.leftHipY, pose.leftHipZ);
  rig.leftKnee.rotation.set(pose.leftKneeX, 0, 0);
  rig.leftFoot.rotation.set(pose.leftFootX, 0, pose.leftFootZ);
  rig.leftToe.rotation.set(pose.leftToeX, 0, 0);

  rig.rightHip.rotation.set(pose.rightHipX, pose.rightHipY, pose.rightHipZ);
  rig.rightKnee.rotation.set(pose.rightKneeX, 0, 0);
  rig.rightFoot.rotation.set(pose.rightFootX, 0, pose.rightFootZ);
  rig.rightToe.rotation.set(pose.rightToeX, 0, 0);
}
