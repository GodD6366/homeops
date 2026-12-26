import * as THREE from 'three';

import type { HomePlan } from '@/app/server/smart-home/floorplan';

// 天空、楼群和林荫道共用昼夜值。天际线由真实楼体遮挡，走到窗边时近景会产生视差。
const SKY = `
  varying vec3 world;
  uniform bool day;
  float hash(vec2 p) {
    vec3 q = fract(p.xyx * vec3(.1031,.1030,.0973));
    q += dot(q,q.yzx+33.33);
    return fract((q.x+q.y)*q.z);
  }
  float noise(vec2 p) {
    vec2 f = fract(p), i = floor(p);
    f = f*f*(3.-2.*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
      mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
  }
  void main() {
    vec3 dir = normalize(world - cameraPosition);
    float level = smoothstep(-.04,.72,dir.y);
    vec3 sky = day ? mix(vec3(.9,.94,1.),vec3(.09,.42,.84),level)
                   : mix(vec3(.105,.118,.234),vec3(.004,.009,.039),level);
    float sun = distance(dir, normalize(vec3(-1.,.386,-.28)));
    vec2 p = 3. * dir.xz / max(.04,dir.y);
    float cumulus = .54*noise(p) + .26*noise(2.3*p) + .14*noise(5.7*p) + .06*noise(15.*p);
    float cloud = smoothstep(.5,.74,cumulus) * smoothstep(.02,.23,dir.y);
    sky = mix(sky,day ? vec3(1.,.99,.95) : vec3(.18,.19,.28),cloud*(day ? .9 : .17));
    sky += (day ? vec3(1.,.79,.51) : vec3(.31,.46,.82)) * .62*exp(-sun*7.);
    sky = mix(sky,vec3(1.,.98,.89),1.-smoothstep(.034,.037,sun));
    if (!day) {
      vec2 uv = vec2(atan(dir.z,dir.x),asin(dir.y))*83.;
      sky += step(.982,hash(floor(uv))) * (1.-smoothstep(.01,.13,length(fract(uv)-.5))) * level;
    }
    gl_FragColor = vec4(sky,1.);
    #include <colorspace_fragment>
  }
`;

const FACADE = `
  varying vec2 grid;
  varying vec3 world;
  varying float wall;
  varying float seed;
  varying float shade;
  uniform bool day;
  float randomCell(vec2 cell) {
    vec3 p = fract(vec3(cell,seed) * vec3(.1031,.103,.0973));
    p += dot(p, p.yzx + 33.33);
    return fract((p.x+p.y)*p.z);
  }
  void main() {
    float fog = smoothstep(8.,43.,length(world-cameraPosition));
    vec3 base = mix(vec3(.21,.33,.41),vec3(.86,.74,.56),seed);
    vec3 color = day ? base : base*.053;
    if (wall > .5) {
      vec2 f = fract(grid);
      float light = randomCell(floor(grid));
      bool glass = seed < .26;
      bool terrace = seed > .54 && abs(floor(grid.x)-2.) < 1.5;
      bool pane = glass ? abs(f.x-.5)<.46 && f.y<.93 :
        abs(f.x-.5)<(terrace ? .4 : .318) && abs(f.y-.51)<(terrace ? .415 : .302);
      if (pane) {
        color = day ? mix(vec3(.075,.137,.19),vec3(.43,.61,.76),light*.64+f.y*.3)
                    : vec3(.008,.018,.048);
        if (!day && light>.58) color = mix(vec3(1.,.49,.115),vec3(1.,.91,.65),light)*(.48+light*.6);
        if (abs(f.x-.5)<.021 || f.y>.751) color*=.46;
        if (glass && day) color += .23*smoothstep(.16,.9,fract(world.x*.16+world.z*.15));
      }
      if (terrace) {
        if (f.y<.28) color = day ? mix(color,base,.65) : color*.26;
        if (abs(f.y-.28)<.024) color *= .3;
        if (f.y>.8) color*=.68;
      }
      if (f.y<.07) color*=.55;
      if (f.y>.93) color*=1.27;
      color = mix(day ? base : base*.05, color, 1.-smoothstep(.38,1.,fwidth(grid.x)+fwidth(grid.y)));
    }
    color *= shade;
    vec3 haze = day ? vec3(.67,.82,.98) : vec3(.047,.077,.155);
    gl_FragColor = vec4(mix(color,haze,fog*(day ? .82 : .48)),1.);
    #include <colorspace_fragment>
  }
`;

/** 只在游戏模式装载。每种几何一次实例绘制，昼夜切换无需重建城市。 */
export function createExterior(plan: HomePlan) {
  const root = new THREE.Group();
  root.name = '窗外';
  root.position.set(plan.widthMm / 2000, 0, plan.heightMm / 2000);
  const day = { value: true };
  const sky = new THREE.Mesh(new THREE.SphereGeometry(46, 40, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide, uniforms: { day }, fragmentShader: SKY,
    vertexShader: `
      varying vec3 world;
      void main() {
        world = (modelMatrix * vec4(position,1.)).xyz;
        gl_Position = projectionMatrix * viewMatrix * vec4(world,1.);
      }
    `,
  }));
  sky.renderOrder = 3;
  root.add(sky);
  let seed = 1269;
  const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;
  const blocks: THREE.Matrix4[] = [], crowns: THREE.Matrix4[] = [], streets: THREE.Matrix4[] = [];
  const matrix = new THREE.Object3D();
  const floor = -8;
  function place(batch: THREE.Matrix4[], angle: number, x: number, y: number, z: number,
    w: number, h: number, d: number) {
    matrix.position.set(x, y, z).applyAxisAngle(THREE.Object3D.DEFAULT_UP, angle);
    matrix.rotation.y = angle;
    matrix.scale.set(w,h,d);
    matrix.updateMatrix();
    batch.push(matrix.matrix.clone());
  }
  place(streets, 0, 0, floor - .12, 0, 76, .22, 76);
  for (let side = 0; side < 4; side++) {
    const angle = side * Math.PI / 2;
    for (const radius of [18, 26, 35]) {
      for (let x = -radius + 3; x < radius - 2; x += 5.7 + random() * 2) {
        const w = 3.2 + random() * 2, d = 3.3 + random();
        const h = radius === 18 ? 4.5 + random()*6.5 : 8 + random()*(radius === 26 ? 7 : 12);
        const z = radius + 2 * random();
        place(blocks, angle, x, floor + h/2, z, w, h, d);
        place(blocks, angle, x, floor + h + .09, z, w+.18, .18, d+.18);
        place(blocks, angle, x-.32, floor + h + .5, z, w*.45, .85, d*.5);
      }
    }
    place(streets, angle, 0, floor + .01, 11.6, 23, .03, 2.7);
    for (let i = -9; i <= 9; i++) {
      place(streets, angle, i*1.2, floor + .031, 11.6, .64, .006, .052);
      for (const z of [9.3, 13.8]) {
        const x = i*1.38, y = floor + 3 + random()*2.7;
        place(streets, angle, x, (floor+y)/2, z, .13, y-floor, .13);
        for (let j = 0; j < 5; j++) {
          const r = .58+random()*.82;
          place(crowns, angle, x+random()-.5,y+random()-.5,z+random()-.5, r, r*.9, r);
        }
      }
    }
  }
  const towers = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.ShaderMaterial({
    uniforms: { day }, fragmentShader: FACADE,
    vertexShader: `
      varying vec2 grid;
      varying vec3 world;
      varying float seed;
      varying float wall;
      varying float shade;
      void main() {
        world = (modelMatrix * instanceMatrix * vec4(position,1.)).xyz;
        vec3 n = normalize(mat3(instanceMatrix)*normal);
        float height = length(instanceMatrix[1].xyz);
        wall = height>1. && abs(n.y)<.5 ? 1. : 0.;
        seed = fract(dot(instanceMatrix[3].xz,vec2(.312,.671)));
        grid = uv * vec2(4.+floor(seed*4.),max(1.,floor(height/.91)));
        shade = .76 + dot(n,vec3(.21,.22,.13));
        gl_Position = projectionMatrix * viewMatrix * vec4(world,1.);
      }
    `,
  }), blocks.length);
  const trees = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1),
    new THREE.MeshLambertMaterial(), crowns.length);
  const road = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), streets.length);
  blocks.forEach((m, i) => towers.setMatrixAt(i,m));
  crowns.forEach((m, i) => {
    trees.setMatrixAt(i,m);
    trees.setColorAt(i, new THREE.Color(0x21544a).lerp(new THREE.Color(0x8aa853), random()));
  });
  streets.forEach((m, i) => {
    road.setMatrixAt(i,m);
    road.setColorAt(i, new THREE.Color(!i ? 0x728667 : m.elements[5] < .01 ? 0xf6deaa : 0x535f67));
  });
  root.add(towers, trees, road);
  return {
    root,
    setDay(value: boolean) {
      day.value = value;
      trees.material.color.setHex(value ? 0xffffff : 0x5b7394);
      road.material.color.setHex(value ? 0xffffff : 0x414f72);
    },
    dispose() {
      root.removeFromParent();
      for (const mesh of [sky, towers, trees, road]) {
        mesh.geometry.dispose();
        mesh.material.dispose();
        if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
      }
    },
  };
}
