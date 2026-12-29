import { useQuery } from "@tanstack/react-query";
import { fetchTreatmentHistory } from "@/lib/treatmentApi";

export const treatmentHistoryKey = (patientKey) => ["treatment-history", patientKey];

export function useTreatmentHistory(patientKey) {
  return useQuery({
    queryKey: treatmentHistoryKey(patientKey),
    queryFn: () => fetchTreatmentHistory(patientKey),
    enabled: Boolean(patientKey),
    retry: false,
    // The page starts this request and the section mounts later: share one response.
    staleTime: 30_000,
    // Health notes are not kept in memory once the page is left.
    gcTime: 0,
  });
}
