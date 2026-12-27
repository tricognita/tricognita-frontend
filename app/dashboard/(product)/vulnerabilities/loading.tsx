import { Skeleton, VStack } from "@/lib/ui";

export default function VulnerabilitiesLoading() {
  return (
    <VStack gap="lg" aria-busy="true" aria-label="Loading vulnerabilities">
      <VStack gap="sm">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-96" />
      </VStack>
      <VStack gap="sm">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </VStack>
    </VStack>
  );
}
