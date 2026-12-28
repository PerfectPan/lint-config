// A sum type dispatched by one flat switch over its discriminant: every case returns, nothing branches inside one.
export type Reading =
  | { kind: "voltage"; value: number }
  | { kind: "current"; value: number }
  | { kind: "resistance"; value: number }
  | { kind: "power"; value: number }
  | { kind: "temperature"; value: number }
  | { kind: "humidity"; value: number }
  | { kind: "pressure"; value: number }
  | { kind: "flow"; value: number }
  | { kind: "level"; value: number }
  | { kind: "speed"; value: number }
  | { kind: "frequency"; value: number }
  | { kind: "phase"; value: number }
  | { kind: "luminance"; value: number }
  | { kind: "noise"; value: number }
  | { kind: "vibration"; value: number }
  | { kind: "torque"; value: number }
  | { kind: "revolutions"; value: number }
  | { kind: "mass"; value: number }
  | { kind: "density"; value: number }
  | { kind: "viscosity"; value: number }
  | { kind: "acidity"; value: number }
  | { kind: "conductivity"; value: number }
  | { kind: "energy"; value: number }
  | { kind: "charge"; value: number };

/** The legend of one reading on a chart. */
export function describeReading(reading: Reading): string {
  switch (reading.kind) {
    case "voltage":
      return `voltage: ${reading.value}`;
    case "current":
      return `current: ${reading.value}`;
    case "resistance":
      return `resistance: ${reading.value}`;
    case "power":
      return `power: ${reading.value}`;
    case "temperature":
      return `temperature: ${reading.value}`;
    case "humidity":
      return `humidity: ${reading.value}`;
    case "pressure":
      return `pressure: ${reading.value}`;
    case "flow":
      return `flow: ${reading.value}`;
    case "level":
      return `level: ${reading.value}`;
    case "speed":
      return `speed: ${reading.value}`;
    case "frequency":
      return `frequency: ${reading.value}`;
    case "phase":
      return `phase: ${reading.value}`;
    case "luminance":
      return `luminance: ${reading.value}`;
    case "noise":
      return `noise: ${reading.value}`;
    case "vibration":
      return `vibration: ${reading.value}`;
    case "torque":
      return `torque: ${reading.value}`;
    case "revolutions":
      return `revolutions: ${reading.value}`;
    case "mass":
      return `mass: ${reading.value}`;
    case "density":
      return `density: ${reading.value}`;
    case "viscosity":
      return `viscosity: ${reading.value}`;
    case "acidity":
      return `acidity: ${reading.value}`;
    case "conductivity":
      return `conductivity: ${reading.value}`;
    case "energy":
      return `energy: ${reading.value}`;
    case "charge":
      return `charge: ${reading.value}`;
  }
}
