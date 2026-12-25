// Use only stable recovery tags for the two mode-specific groups. The
// complement covers every other case, including untagged development tests.
const modes = {
  reader: /(?:^|\s)@recovery\/[^/\s]+\/reader\//,
  video: /(?:^|\s)@recovery\/[^/\s]+\/video\//
};

export function recoveryShard() {
  const value = process.env.ZENDIO_RECOVERY_SHARD;
  if (value === undefined || value === 'reader' || value === 'video' || value === 'other')
    return value;
  throw new Error('Unknown recovery shard');
}

export function recoverySelection(installed: boolean): {
  grep?: RegExp | RegExp[];
  grepInvert?: RegExp[];
} {
  const shard = recoveryShard();
  // In State, Reader and Options run in different files. Its two workers
  // can handle those expensive groups together. Production has one worker.
  const reader = installed ? [modes.reader] : [modes.reader, /(?:^|\s)@recovery\/options\//];
  if (shard === 'reader') return { grep: reader };
  if (shard === 'video') return { grep: modes.video };
  return {
    ...(installed ? { grep: /(?:^|\s)@recovery\// } : {}),
    ...(shard === 'other' ? { grepInvert: [...reader, modes.video] } : {})
  };
}
