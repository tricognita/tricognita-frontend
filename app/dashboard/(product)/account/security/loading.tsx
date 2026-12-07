import { Skeleton, VStack } from "@/lib/ui";

export default function AccountSecurityLoading() {
  return (
    <VStack gap="lg" aria-busy="true" aria-label="Loading account security">
      <VStack gap="sm">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-72" />
      </VStack>
      <VStack gap="sm">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-24 w-full" />
        ))}
      </VStack>
    </VStack>
  );
}
