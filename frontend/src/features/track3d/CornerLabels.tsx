import { useEffect, useMemo } from 'react';
import { cornerLabel, cornerLabelPosition } from './geometry';
import { labelTexture } from './sceneObjects';
import type { Corner } from './types';

/** Label height as a fraction of the viewport (sprites without size attenuation keep a constant screen size). */
const LABEL_SCREEN_HEIGHT = 0.032;

export type CornerLabelsProps = { corners: Corner[] };

/**
 * Corner numbers as billboards, pushed outward along MultiViewer's label angle. Canvas sprites rather than drei's
 * Text, whose default font is fetched from a third-party CDN.
 */
export function CornerLabels({ corners }: CornerLabelsProps) {
  const labels = useMemo(() => corners.map(corner => ({ key: `${corner.number}${corner.letter}-${corner.distance_m}`, position: cornerLabelPosition(corner), ...labelTexture(cornerLabel(corner)) })), [corners]);
  useEffect(() => () => labels.forEach(label => label.texture.dispose()), [labels]);

  return <group name="corner-labels">
    {labels.map(label => <sprite key={label.key} position={label.position} scale={[LABEL_SCREEN_HEIGHT * label.aspect, LABEL_SCREEN_HEIGHT, 1]} renderOrder={10}>
      <spriteMaterial map={label.texture} sizeAttenuation={false} transparent depthWrite={false} fog={false}/>
    </sprite>)}
  </group>;
}
