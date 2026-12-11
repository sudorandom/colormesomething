import React from 'react';
import {
  ANDROID_BETA_URL,
  IOS_BETA_URL,
  type VisitorMobilePlatform,
} from '../lib/betaLinks';
import { useI18n } from '../lib/i18n';

const AppleStoreGlyph: React.FC<{ size?: number }> = ({ size = 24 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
    className="store-badge-glyph"
  >
    <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.33c.68-.83 1.14-1.97 1.01-3.12-.98.04-2.17.65-2.87 1.48-.63.72-1.18 1.89-1.03 3.01 1.09.08 2.21-.55 2.89-1.37z" />
  </svg>
);

const GooglePlayGlyph: React.FC<{ size?: number }> = ({ size = 22 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    className="store-badge-glyph"
  >
    <path
      d="M3.61 2.24A1.56 1.56 0 0 0 3.2 3.3v17.4c0 .41.15.79.41 1.06l.06.05 9.75-9.75v-.22L3.67 2.19l-.06.05z"
      fill="#4285F4"
    />
    <path
      d="M16.67 15.42l-3.25-3.25v-.24l3.25-3.25.07.04 3.85 2.19c1.1.62 1.1 1.64 0 2.27l-3.85 2.19-.07.05z"
      fill="#FBBC04"
    />
    <path
      d="M16.74 15.37L13.42 12 3.61 21.81c.36.38.96.43 1.64.05l11.49-6.49z"
      fill="#EA4335"
    />
    <path
      d="M16.74 8.68L5.25 2.19c-.68-.38-1.28-.33-1.64.05L13.42 12l3.32-3.32z"
      fill="#34A853"
    />
  </svg>
);

export interface BetaStoreBadgesProps {
  size?: 'lg' | 'compact';
  highlightPlatform?: VisitorMobilePlatform;
  className?: string;
}

export const BetaStoreBadges: React.FC<BetaStoreBadgesProps> = ({
  size = 'lg',
  highlightPlatform = 'desktop',
  className = '',
}) => {
  const { t } = useI18n();
  const glyphSize = size === 'compact' ? 19 : 25;

  const iosBadge = (
    <a
      key="ios"
      href={IOS_BETA_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={`store-badge-btn store-badge-ios ${size === 'compact' ? 'is-compact' : ''} ${
        highlightPlatform === 'ios' ? 'is-recommended' : ''
      }`}
      aria-label={t('beta.iosBadgeAria')}
    >
      <AppleStoreGlyph size={glyphSize} />
      <span className="store-badge-copy">
        <span className="store-badge-sub">{t('beta.iosBadgeSub')}</span>
        <span className="store-badge-title">App Store</span>
      </span>
      <span className="store-beta-tag">{t('common.beta')}</span>
    </a>
  );

  const androidBadge = (
    <a
      key="android"
      href={ANDROID_BETA_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={`store-badge-btn store-badge-android ${size === 'compact' ? 'is-compact' : ''} ${
        highlightPlatform === 'android' ? 'is-recommended' : ''
      }`}
      aria-label={t('beta.androidBadgeAria')}
    >
      <GooglePlayGlyph size={glyphSize - 2} />
      <span className="store-badge-copy">
        <span className="store-badge-sub">{t('beta.androidBadgeSub')}</span>
        <span className="store-badge-title">Google Play</span>
      </span>
      <span className="store-beta-tag">{t('common.beta')}</span>
    </a>
  );

  return (
    <div
      className={`store-badges-row ${size === 'compact' ? 'is-compact' : ''} ${className}`.trim()}
    >
      {highlightPlatform === 'android' ? [androidBadge, iosBadge] : [iosBadge, androidBadge]}
    </div>
  );
};
