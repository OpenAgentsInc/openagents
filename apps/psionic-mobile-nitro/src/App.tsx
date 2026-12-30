import { Text, View } from "nitro-ui-renderer";

/**
 * Wave N0 scaffold root for Psionic Code Mobile (Nitro UI).
 * Replaced in Waves N1-N3 with the 4-tab Psionic Code shell (Inbox · Thread · Hosts · Gym).
 */
export function PsionicCodeApp() {
  return (
    <View
      layout={{
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        gap: 8,
      }}
      style={{
        background: "#000000",
      }}
    >
      <Text color="#ffffff" fontSize={22} fontWeight="bold">
        Psionic Code
      </Text>
      <Text color="#8e8e93" fontSize={14}>
        Nitro UI workspace scaffold ready (Wave N0)
      </Text>
    </View>
  );
}
