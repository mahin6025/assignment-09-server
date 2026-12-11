import express from "express";
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";
import cors from "cors";
import { createRemoteJWKSet, jwtVerify } from "jose";
import Stripe from "stripe";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const app = express();
app.use(cors({
  origin: process.env.CLIENT_URL || "http://localhost:3000",
  credentials: true
}));
app.use(express.json());

const port = process.env.PORT || 8000;

const client = new MongoClient(process.env.MONGODB_URI);
let menuItemCollection;
let orderCollection;
let paymentCollection;
let userCollection;

// ডাটাবেস কানেকশন ফাংশন
async function connectToMongoDB() {
  try {
    if (!menuItemCollection) {
      await client.connect();
      console.log("You successfully connected to MongoDB!");
      const db = client.db("pizzahub");

menuItemCollection = db.collection("menuItems"); // নতুন
orderCollection = db.collection("orders"); // নতুন
paymentCollection = db.collection("payments");
userCollection = db.collection("user");
    }

    return menuItemCollection;
  } catch (err) {
    
    console.error("MongoDB Connection Error:", err);
    throw err;
  }
}

// একটি মিডলওয়্যার যা প্রতিটি রিকোয়েস্টের আগে ডাটাবেস কানেক্টেড কিনা নিশ্চিত করে
app.use(async (req, res, next) => {
  try {
    await connectToMongoDB();
    next();
  } catch (error) {
    res.status(500).json({ error: "Database connection failed" });
  }
});

//jwt middleware
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return res.status(401).send({ msg: "Unauthorized!" });
  }

  const token = authHeader.split(" ")[1];

  if (!token) {
    return res.status(401).send({ msg: "Unauthorized!" });
  }

  const JWKS = createRemoteJWKSet(
    new URL(`${process.env.CLIENT_URL}/api/auth/jwks`),
  );

  try {
    const { payload } = await jwtVerify(token, JWKS);

    next();
  } catch (error) {
    return res.status(500).send({ msg: "Server Error!" });
  }
};

// ---------------- Admin Middleware ----------------

const verifyAdmin = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return res.status(401).send({ msg: "Unauthorized!" });
  }

  const token = authHeader.split(" ")[1];

  if (!token) {
    return res.status(401).send({ msg: "Unauthorized!" });
  }

  const JWKS = createRemoteJWKSet(
    new URL(`${process.env.CLIENT_URL}/api/auth/jwks`),
  );

  try {
    const { payload } = await jwtVerify(token, JWKS);

    // শুধুমাত্র admin রোল থাকলে অনুমতি
    if (payload.role !== "admin") {
      return res.status(403).send({
        msg: "আপনি অ্যাডমিন নন! এই কাজটি করার অনুমতি আপনার নেই।",
      });
    }

    req.user = payload;
    next();
  } catch (error) {
    return res.status(500).send({ msg: "Server Error!" });
  }
};

// ---------------- সব রাউটগুলো এখানে থাকবে ----------------
app.get("/", (req, res) => {
  res.send("Hello World from PH..");
});

app.post("/menu-items", verifyToken, async (req, res) => {
  try {
    const data = {
      ...req.body,
      status: "pending",
      createdAt: new Date(),
    };

    const result = await menuItemCollection.insertOne(data);

    res.status(201).send(result);
  } catch (err) {
    res.status(500).send({
      message: "Failed to create menu item",
      error: err.message,
    });
  }
});

// Get All Approved Menu Items
app.get("/menu-items", verifyToken, async (req, res) => {
  try {
    const menuItems = await menuItemCollection
      .find({ status: "approved" })
      .sort({ createdAt: -1 })
      .toArray();

    res.send(menuItems);
  } catch (err) {
    res.status(500).send({
      message: "Failed to fetch menu items",
      error: err.message,
    });
  }
});

app.get("/menu-items/:id", async (req, res) => {
  try {
    const menuItem = await menuItemCollection.findOne({
      _id: new ObjectId(req.params.id),
    });
    if (!menuItem) return res.status(404).send({ message: "Menu item not found" });
    res.send(menuItem);
  } catch (err) {
    res
      .status(500)
      .send({ message: "Failed to fetch menu item", error: err.message });
  }
});

app.get("/my-menu-items/:email", async (req, res) => {
  try {
    const menuItems = await menuItemCollection
      .find({ userEmail: req.params.email })
      .sort({ createdAt: -1 })
      .toArray();
    res.send(menuItems);
  } catch (err) {
    res
      .status(500)
      .send({ message: "Failed to fetch menu items", error: err.message });
  }
});

app.put("/menu-items/:id", async (req, res) => {
  try {
    const result = await menuItemCollection.updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: req.body },
    );
    res.send(result);
  } catch (err) {
    res
      .status(500)
      .send({ message: "Failed to update menu item", error: err.message });
  }
});

app.delete("/menu-items/:id", verifyAdmin, async (req, res) => {
  try {
    const result = await menuItemCollection.deleteOne({
      _id: new ObjectId(req.params.id),
    });
    res.send(result);
  } catch (err) {
    res
      .status(500)
      .send({ message: "Failed to delete menu item", error: err.message });
  }
});

app.post("/menu-items/:id/join", async (req, res) => {
  try {
    const { email } = req.body;
    const menuItemId = req.params.id;

    if (!email) return res.status(400).send({ message: "Email is required" });

    const menuItem = await menuItemCollection.findOne({ _id: new ObjectId(menuItemId) });
    if (!menuItem) return res.status(404).send({ message: "Menu item not found" });

    if (menuItem.userEmail === email) {
      return res
        .status(400)
        .send({ message: "You are the creator of this menu item" });
    }

    if (menuItem.members && menuItem.members.includes(email)) {
      return res
        .status(400)
        .send({ message: "You have already joined this menu item" });
    }

    const result = await menuItemCollection.updateOne(
      { _id: new ObjectId(menuItemId) },
      { $addToSet: { members: email } },
    );

    res.send({ success: true, message: "Joined successfully", result });
  } catch (err) {
    res.status(500).send({ message: "Failed to join", error: err.message });
  }
});

app.get("/joined-menu-items/:email", async (req, res) => {
  try {
    const menuItems = await menuItemCollection
      .find({ members: req.params.email })
      .sort({ createdAt: -1 })
      .toArray();
    res.send(menuItems);
  } catch (err) {
    res
      .status(500)
      .send({ message: "Failed to fetch joined menu items", error: err.message });
  }
});

app.patch("/menu-items/:id/approve", verifyAdmin, async (req, res) => {
  try {
    const id = req.params.id;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        message: "Invalid Menu Item ID",
      });
    }

    const result = await menuItemCollection.updateOne(
      {
        _id: new ObjectId(id),
        status: "pending",
      },
      {
        $set: {
          status: "approved",
          approvedAt: new Date(),
        },
      },
    );

    if (result.matchedCount === 0) {
      return res.status(404).send({
        message: "Pending menu item not found",
      });
    }

    res.send({
      success: true,
      message: "Menu item approved successfully",
      result,
    });
  } catch (err) {
    res.status(500).send({
      message: "Failed to approve menu item",
      error: err.message,
    });
  }
});

// Admin: Get All Menu Items (Pending + Approved)
app.get("/admin/menu-items", verifyAdmin, async (req, res) => {
  try {
    const menuItems = await menuItemCollection
      .find({
        status: { $in: ["pending", "approved"] },
      })
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).send(menuItems);
  } catch (err) {
    res.status(500).send({
      message: "Failed to fetch menu items",
      error: err.message,
    });
  }
});

// Payments Related APIs

app.post("/payments/checkout-verify", async (req, res) => {
  const { sessionId } = req.body;

  if (!sessionId) {
    return res.send({
      success: false,
      message: "Session ID is required",
    });
  }

  const { status, payment_status, customer_email, metadata, payment_intent } =
    await stripe.checkout.sessions.retrieve(sessionId);

  // 1. Check if this is a used session
  // 2. Check if the session ID belongs to the currently logged-in user
  // 3. Insert sessionId into the payment Collection
  // 4. Update user information as a premium user

  if (status === "complete" && payment_status === "paid") {
    const sessionQuery = { sessionId };

    const existingPayment = await paymentCollection.findOne(sessionQuery);

    if (existingPayment) {
      return res.send({
        success: false,
        message: "Payment already verified",
      });
    }

    const payment = {
      sessionId,
      status,
      payment_status,
      customer_email,
      userId: metadata.userId,
      payment_date: new Date(),
      payment_intent,
    };

    const result = await paymentCollection.insertOne(payment);

    // Update the user table
    const query = {
      _id: new ObjectId(metadata.userId),
    };

    console.log("Updating user to premium:", query);

    const updatedDoc = {
      $set: {
        premium: true,
      },
    };

    const updateResult = await userCollection.updateOne(query, updatedDoc);

    res.send({
      success: true,
      result,
      updateResult,
    });

    return;
  }

  res.send({
    success: false,
    message: "Payment verification failed",
  });
});

// Get All Payments
app.get("/payments", async (req, res) => {
  try {
    const payments = await paymentCollection
      .find({})
      .sort({ payment_date: -1 })
      .toArray();

    res.status(200).send(payments);
  } catch (err) {
    res.status(500).send({
      message: "Failed to fetch payments",
      error: err.message,
    });
  }
});

// টেস্ট করার জন্য সব ইউজার দেখার রাউট (সবার জন্য উন্মুক্ত, শুধু টেস্টের জন্য)
app.get("/user", async (req, res) => {
  try {
    const user = await userCollection.find({}).toArray();
    res.send(user);
  } catch (err) {
    res.status(500).send({ message: "Failed to fetch users", error: err.message });
  }
});
// ---------------- Vercel এর জন্য এক্সপোর্ট ----------------
// লোকাল মেশিনে চালানোর জন্য app.listen, তবে Vercel-এ এটি স্কিপ হবে
if (process.env.NODE_ENV !== "production") {
  app.listen(port, () => {
    console.log(`amar server chole ${port}`);
  });
}

// Vercel-কে সার্ভার রিকোয়েস্ট হ্যান্ডেল করার জন্য app এক্সপোর্ট করা আবশ্যক
export default app;