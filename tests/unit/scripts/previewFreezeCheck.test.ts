import { validateFreezeComparisons } from '../../../scripts/preview-freeze-check.mjs';

const FROZEN_ARTIFACTS = [
  {
    fileName: 'index.html',
    label: 'original reference index.html vs current generated preview index.html',
    originalSha256: 'bb5ff6b884fffe81bc5dcc1d8e9c32d2d79d6645d23efbc68b13567d229a62ff',
    currentSha256: 'c74e262b77e804a25be4f43ac095f36d4dd69e63db9156b9fff7fe856659162c'
  },
  {
    fileName: 'styles.css',
    label: 'original reference styles.css vs current generated preview styles.css',
    originalSha256: '8df52cb64cbd04975f9f005641d087e4aeddcd0f62b7a86695432caf213e87b8',
    currentSha256: '79ec11e43c809fc1eb6b2a41fc07a9629c7c34bbe07c90b49575bb9c09aa8b04'
  },
  {
    fileName: 'index.js',
    label: 'original reference index.js vs current generated preview index.js',
    originalSha256: '9020ccbd91acd691eccd3fdf568b9a90efbddf0a35d79f36ef1caba702fa0c07',
    currentSha256: 'c5b9fa2e32f68dd30af8bc57aeba3618f67e8bbcb47d22f014fba8e6c6bb049f'
  }
];

function createPassingComparisons(): Parameters<typeof validateFreezeComparisons>[0] {
  return [
    ...FROZEN_ARTIFACTS.map((artifact) => ({
      label: artifact.label,
      equal: false,
      missing: [],
      leftSha256: artifact.originalSha256,
      rightSha256: artifact.currentSha256
    })),
    {
      label: 'current generated standalone preview',
      missing: [],
      sha256: 'febe6aa4fdfbf14c60bc03ba3eccdb827393fa2d1d2021601917f734026b4eda'
    },
    {
      label: 'production source options/index.html vs latest built options/index.html',
      equal: true,
      missing: []
    }
  ];
}

describe('preview freeze check', () => {
  it('accepts the reviewed reference and current bytes', () => {
    expect(() => validateFreezeComparisons(createPassingComparisons())).not.toThrow();
  });

  it('rejects an absent or repeated comparison', () => {
    const comparisons = createPassingComparisons();
    expect(() => validateFreezeComparisons(comparisons.slice(1))).toThrow('exactly one comparison');
    expect(() => validateFreezeComparisons([...comparisons, ...comparisons.slice(0, 1)])).toThrow(
      'exactly one comparison'
    );
  });

  it.each([0, 1, 2])('rejects drift on either side of frozen pair %i', (index) => {
    for (const field of ['leftSha256', 'rightSha256']) {
      const comparisons = createPassingComparisons().map((item, position) =>
        position === index ? { ...item, [field]: '0'.repeat(64) } : item
      );
      expect(() => validateFreezeComparisons(comparisons)).toThrow('drift');
    }
  });

  it('rejects partial external references, standalone drift and stale Options output', () => {
    const comparisons = createPassingComparisons();
    const [html, , , standalone, production] = comparisons;
    if (!html || !standalone || !production) throw new Error('Incomplete comparison fixture');
    html.missing = ['index.html'];
    standalone.sha256 = '0'.repeat(64);
    production.equal = false;
    for (const error of [
      'missing index.html',
      'standalone digest mismatch',
      'expected exact match'
    ])
      expect(() => validateFreezeComparisons(comparisons)).toThrow(error);
  });
});
