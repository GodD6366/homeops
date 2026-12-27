import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/** 缓存静止户型的颜色与深度，让气流、屏幕等动效继续被前方家具正确遮挡。 */
export function createSceneBackdrop(renderer: THREE.WebGLRenderer) {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    colorSpace: THREE.SRGBColorSpace,
    depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
    samples: 2,
  });
  const material = new THREE.ShaderMaterial({
    uniforms: { image: { value: target.texture }, depth: { value: target.depthTexture } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: `
      uniform sampler2D image;
      uniform highp sampler2D depth;
      void main() {
        ivec2 pixel = ivec2(gl_FragCoord.xy);
        gl_FragColor = texelFetch(image, pixel, 0);
        gl_FragDepth = texelFetch(depth, pixel, 0).x;
        #include <colorspace_fragment>
      }`,
    depthFunc: THREE.AlwaysDepth,
    blending: THREE.NoBlending,
  });
  const quad = new FullScreenQuad(material);
  return {
    capture(scene: THREE.Scene, camera: THREE.Camera, effects: THREE.Group) {
      target.setSize(renderer.domElement.width, renderer.domElement.height);
      effects.visible = false;
      try {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
      } finally {
        renderer.setRenderTarget(null);
        effects.visible = true;
      }
    },
    draw(effects: THREE.Group, camera: THREE.Camera) {
      quad.render(renderer);
      renderer.autoClear = false;
      renderer.render(effects, camera);
      renderer.autoClear = true;
    },
    dispose() {
      target.dispose();
      material.dispose();
      quad.dispose();
    },
  };
}
