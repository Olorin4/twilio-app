// What a contact is to the dispatcher: a Driver or a Broker, or neither.
export const CONTACT_TYPES = [
  { value: "", label: "None" },
  { value: "driver", label: "Driver" },
  { value: "broker", label: "Broker" },
];

export function contactTypeLabel(value) {
  return (
    CONTACT_TYPES.find((type) => type.value === value && value)?.label || ""
  );
}

// The API takes null to clear the type.
export function contactTypeBody(value) {
  return value === "driver" || value === "broker" ? value : null;
}
