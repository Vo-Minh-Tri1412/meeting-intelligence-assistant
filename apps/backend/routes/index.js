import fs from "node:fs";
import path from "node:path";
import users from "./users.js";
import meets from "./meets.js";

const configRoutes = (app, { frontendDist } = {}) => {
  app.use("/user", users);
  app.use("/meeting", meets);

  const indexHtml = frontendDist ? path.join(frontendDist, "index.html") : null;
  app.use("*", async (req, res) => {
    if (
      req.method === "GET" &&
      indexHtml &&
      fs.existsSync(indexHtml) &&
      (req.headers.accept || "").includes("text/html")
    ) {
      return res.sendFile(indexHtml);
    }
    return res.status(404).json({ Error: "Page not found" });
  });
};

export default configRoutes;
