import { authenticate } from "../shopify.server";
import db from "../db.server";

export const action = async ({ request }) => {
  const { shop, session, topic } = await authenticate.webhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  // Webhook requests can trigger multiple times and after an app has already been uninstalled.
  // If this webhook already ran, the session may have been deleted previously.
  if (session) {
    await db.session.deleteMany({ where: { shop } });
  }
  // The shop's access log and the carts sent to customers go with the app.
  await db.accessLog.deleteMany({ where: { shop } });
  await db.preparedCart.deleteMany({ where: { shop } });

  return new Response();
};
