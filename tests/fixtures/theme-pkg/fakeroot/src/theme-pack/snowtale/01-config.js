/* fakeroot snowtale settings spec: the single source for snowtale.schema. */
function zuSnowSettingsSpec() {
  return {
    schema: 1,
    key: "snowtale",
    fields: {
      density: { type: "number", min: 40, max: 950 },
      accumulation: { type: "boolean" }
    },
    defaults: { density: 320, accumulation: true },
    stats: { metrics: ["landedFlakes"] }
  };
}
