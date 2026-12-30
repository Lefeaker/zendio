export const ROUTING_CONFLICT_KEY = 'zendio.conflictingRoutingSnapshot.v1';
export const RECOVERY_KEY = 'zendio.damagedRoutingSnapshot.v1';
export const copyKeys = [ROUTING_CONFLICT_KEY, RECOVERY_KEY] as const;
export type CopyKey = (typeof copyKeys)[number];
export type RoutingChoice = {
  kind: 'routingReview';
  action: 'restore' | 'retain' | 'delete' | 'migrate';
  positions?: number[];
  expected: string;
  key: CopyKey;
  index?: number;
};
