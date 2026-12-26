import styles from './ui-primitives.module.css';

import type { CSSProperties, HTMLAttributes } from 'react';

interface CutCornerPanelProps extends HTMLAttributes<HTMLDivElement> {
  /** 切角大小（px），默认 12。 */
  cut?: number;
  /** 浮层（弹窗等）用不透明底，避免下层内容透出。 */
  solid?: boolean;
}

/** 断线直角面板：四边完整，右上 / 左下两角切开，边框线在切口处不接合。 */
export default function CutCornerPanel({ cut = 12, solid, className, style, ...rest }: CutCornerPanelProps) {
  const classes = [styles.cutPanel, solid ? styles.cutPanelSolid : '', className ?? ''].filter(Boolean).join(' ');
  return <div className={classes} style={{ '--cut': `${cut}px`, ...style } as CSSProperties} {...rest} />;
}
