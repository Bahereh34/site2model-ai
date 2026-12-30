// Every tree is always drawn. Trees near the camera get full crowns and trunks;
// distant ones get simpler crowns, chosen per map tile as the camera moves.
import React, { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const TILE = 150, DETAIL_DISTANCE = 450; // meters

const UNIT = {
  trunk: () => new THREE.CylinderGeometry(.64, 1, 1, 6, 1, true),
  round: detail => new THREE.IcosahedronGeometry(1, detail),
  cone: detail => new THREE.ConeGeometry(1, 1, detail ? 9 : 5),
};

// Position and size of one tree's trunk and crown.
export function shape(tree, heightAt) {
  const [east,north] = tree.position, h = tree.height_m, r = tree.crown_diameter_m/2, ground = heightAt(east,north);
  const conifer = tree.leaf_type === 'needleleaved', trunk = h*(conifer?.2:.45), crown = h*(conifer?.85:.7);
  return {conifer, trunk:[[east,ground+trunk/2,-north],[h*.028,trunk,h*.028]], crown:[[east,ground+h-crown/2,-north],[r,conifer?crown:crown/2,r]]};
}
const matrix = ([p,s]) => new THREE.Matrix4().compose(new THREE.Vector3(...p), new THREE.Quaternion(), new THREE.Vector3(...s));
const trunkMaterial = () => new THREE.MeshStandardMaterial({color:'#7a5c43', roughness:1});
const crownMaterial = () => new THREE.MeshStandardMaterial({color:'#5f8f58', roughness:1, flatShading:true});

export function Trees({ trees, terrain, heightAt }) {
  const forest = useMemo(() => {
    const group = new THREE.Group(), tiles = new Map(), owned = [];
    const own = x => { owned.push(x); return x; };
    group.name = 'Trees (display)';
    for (const tree of trees || []) {
      const key = tree.position.map(v => Math.floor(v/TILE)).join();
      if (!tiles.has(key)) tiles.set(key, []);
      tiles.get(key).push(shape(tree, heightAt));
    }
    const geo = {trunk:own(UNIT.trunk()), round:[0,1].map(d=>own(UNIT.round(d))), cone:[0,1].map(d=>own(UNIT.cone(d)))}, bark = own(trunkMaterial()), leaf = own(crownMaterial());
    const instances = (geometry, material, list) => {
      const mesh = own(new THREE.InstancedMesh(geometry, material, list.length));
      list.forEach((item,i) => mesh.setMatrixAt(i, matrix(item)));
      mesh.castShadow = true; mesh.receiveShadow = material === leaf; mesh.computeBoundingSphere();
      return mesh;
    };
    const lods = [...tiles.values()].map(items => {
      const levels = [0,1].map(d => {
        const level = new THREE.Group();
        for (const [conifer,name] of [[false,'round'],[true,'cone']]) { const list = items.filter(t=>t.conifer===conifer).map(t=>t.crown); if (list.length) level.add(instances(geo[name][d], leaf, list)); }
        if (d) level.add(instances(geo.trunk, bark, items.map(t=>t.trunk)));
        level.visible = !d; group.add(level);
        return level;
      });
      return {levels, sphere:new THREE.Box3().setFromPoints(items.map(t=>new THREE.Vector3(...t.crown[0]))).getBoundingSphere(new THREE.Sphere())};
    });
    return {group, lods, dispose:()=>owned.forEach(o=>o.dispose())};
  }, [trees, terrain, heightAt]);
  useEffect(() => () => forest.dispose(), [forest]);
  useFrame(({camera}) => {
    for (const {levels:[far,near], sphere} of forest.lods) {
      const detailed = camera.position.distanceTo(sphere.center)-sphere.radius < DETAIL_DISTANCE*(near.visible ? 1.1 : 1);
      near.visible = detailed; far.visible = !detailed;
    }
  });
  return <primitive object={forest.group}/>;
}

// GLB files need ordinary meshes (many programs cannot read GPU instances).
export function treesForExport(trees, heightAt) {
  const group = new THREE.Group(), detail = trees.length > 4000 ? 0 : 1, trunks = [], crowns = [];
  group.name = 'Trees';
  for (const tree of trees) {
    const t = shape(tree, heightAt), crown = t.conifer ? UNIT.cone(detail).toNonIndexed() : UNIT.round(detail);
    trunks.push(UNIT.trunk().applyMatrix4(matrix(t.trunk))); crowns.push(crown.applyMatrix4(matrix(t.crown)));
  }
  if (trunks.length) for (const [name,list,material] of [['Tree trunks',trunks,trunkMaterial()],['Tree crowns',crowns,crownMaterial()]]) { const mesh = new THREE.Mesh(mergeGeometries(list), material); mesh.name = name; group.add(mesh); }
  return group;
}
