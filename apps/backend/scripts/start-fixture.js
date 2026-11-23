process.env.DEV_NO_MONGO = "true";
process.env.REDIS_URL = "";

console.log("");
console.log("Starting Meeting Intelligence in MongoDB-free fixture mode.");
console.log("Test accounts:");
console.log("  AAA  aaa@test.local  password: aaa");
console.log("  BBB  bbb@test.local  password: bbb");
console.log("  CCC  ccc@test.local  password: ccc");
console.log("Fixture meeting:");
console.log("  11111111-1111-4111-8111-111111111111");
console.log("  Password: 123456");
console.log("");

await import("../app.js");
