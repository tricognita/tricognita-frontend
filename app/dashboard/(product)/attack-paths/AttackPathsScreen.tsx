"use client";

import { ATTACK_PATHS_PATH, fetchAttackPaths } from "@/lib/api/security-graph";
import { AttackPathsView } from "@/lib/product/AttackPathsView";
import { CloudPage, Loaded } from "@/lib/product/GraphShared";

export function AttackPathsScreen() {
  return (
    <CloudPage title="Attack paths" description="How someone outside, or with a weakly protected user, could reach full control or data in your AWS accounts.">
      <Loaded path={ATTACK_PATHS_PATH} fetcher={fetchAttackPaths} what="attack paths">
        {(data) => <AttackPathsView data={data} />}
      </Loaded>
    </CloudPage>
  );
}
