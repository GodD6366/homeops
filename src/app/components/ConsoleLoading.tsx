import styles from './console-loading.module.css';

interface ConsoleLoadingProps {
  label: string;
  variant?: 'overview' | 'list' | 'cards' | 'settings' | 'inline';
}

/** 控制台与嵌入的 HomeLab 页面共用。读屏只播报状态，骨架不模拟真实数值。 */
export function ConsoleLoading({ label, variant = 'list' }: ConsoleLoadingProps) {
  const cards = variant === 'overview' || variant === 'cards';
  return (
    <div className={`${styles.loading} ${styles[variant]}`} role="status">
      <div className={styles.caption}>
        <span className={styles.spinner} aria-hidden="true" />
        {label}
      </div>
      {variant !== 'inline' && (
        <div className={styles.preview} aria-hidden="true">
          {cards && (
            <div className={styles.grid}>
              {Array.from({ length: variant === 'cards' ? 4 : 2 }, (_, index) => (
                <div key={index} className={styles.panel}>
                  <div className={styles.line}><i /><i /><i /></div>
                  <div className={styles.fields}><i /><i /><i /></div>
                </div>
              ))}
            </div>
          )}
          {variant !== 'cards' && (
            <div className={styles.panel}>
              <div className={styles.tabs}><i /><i /><i /></div>
              {['34%', '51%', '43%', '59%', '38%'].map(width => (
                <div key={width} className={styles.line}>
                  <i /><i style={{ width }} /><i />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
