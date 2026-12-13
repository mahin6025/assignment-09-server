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
      // await client.connect();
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
     req.user = payload;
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
    // ১. ডাটাবেস থেকে ইউজারকে খুঁজে বের করা (Premium চেক করার জন্য)
    const user = await userCollection.findOne({ email: req.user.email });

    if (!user || !user.premium) {
      return res.status(403).send({ 
        message: "You need a Premium subscription to add menu items." 
      });
    }

    // ২. ডাটা তৈরি করা
    const data = {
      ...req.body,
      vendorEmail: req.user.email, // টোকেন থেকে ইমেইল নেওয়া হলো
      vendorName: req.user.name,   // টোকেন থেকে নাম নেওয়া হলো
      status: "pending",           // শুরুতে পেন্ডিং থাকবে
      createdAt: new Date(),
    };

    // ৩. MongoDB-তে সেভ করা
    const result = await menuItemCollection.insertOne(data);

    res.status(201).send({
      success: true,
      message: "Menu item submitted successfully",
      result
    });
  } catch (err) {
    res.status(500).send({
      message: "Failed to create menu item",
      error: err.message,
    });
  }
});

// Get All Approved Menu Items
app.get("/menu-items", async (req, res) => {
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

// Vendor Stats for Dashboard
app.get("/vendor/stats/:email", verifyToken, async (req, res) => {
  try {
    const email = req.params.email;

    // ১. মোট মেনু আইটেম
    const totalItems = await menuItemCollection.countDocuments({ vendorEmail: email });

    // ২. অ্যাপ্রুভড আইটেম (Active)
    const activeItems = await menuItemCollection.countDocuments({ 
      vendorEmail: email, 
      status: "approved" 
    });

    // ৩. পেন্ডিং অর্ডার সংখ্যা
    const pendingOrders = await orderCollection.countDocuments({ 
      vendorEmail: email, 
      status: "pending" 
    });

    // ৪. অ্যাক্সেপ্টেড অর্ডার সংখ্যা
    const acceptedOrders = await orderCollection.countDocuments({ 
      vendorEmail: email, 
      status: "accepted" 
    });

    // ৫. সাম্প্রতিক পেন্ডিং অর্ডারের লিস্ট (সর্বোচ্চ ৫টি)
    const recentOrders = await orderCollection
      .find({ vendorEmail: email, status: "pending" })
      .sort({ createdAt: -1 })
      .limit(5)
      .toArray();

    // রেসপন্স পাঠানো
    res.send({
      totalItems,
      activeItems,
      pendingOrders,
      acceptedOrders,
      recentOrders, // <-- নতুন ফিল্ড যোগ করা হলো
    });
  } catch (err) {
    res.status(500).send({ message: "Failed to fetch stats", error: err.message });
  }
});
// Customer Stats for Dashboard
app.get("/customer/stats/:email", verifyToken, async (req, res) => {
  try {
    const email = req.params.email;

    // মোট, পেন্ডিং, অ্যাক্সেপ্টেড, রিজেক্টেড কাউন্ট
    const totalOrders = await orderCollection.countDocuments({ customerEmail: email });
    const pendingOrders = await orderCollection.countDocuments({ customerEmail: email, status: "pending" });
    const acceptedOrders = await orderCollection.countDocuments({ customerEmail: email, status: "accepted" });
    const rejectedOrders = await orderCollection.countDocuments({ customerEmail: email, status: "rejected" });

    // শুধুমাত্র পেন্ডিং অর্ডারগুলো (সাম্প্রতিক ৫টি)
    const recentPendingOrders = await orderCollection
      .find({ customerEmail: email, status: "pending" }) // যেহেতু Accept/Reject হলে এখানে থাকবে না
      .sort({ createdAt: -1 })
      .limit(5)
      .toArray();

    res.send({
      totalOrders,
      pendingOrders,
      acceptedOrders,
      rejectedOrders,
      recentPendingOrders,
    });
  } catch (err) {
    res.status(500).send({ message: "Failed to fetch customer stats", error: err.message });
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
      .find({ vendorEmail: req.params.email }) // userEmail এর জায়গায় vendorEmail করা হলো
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

// Create a New Order (Customer)
// Create a New Order (Customer)
app.post("/orders", verifyToken, async (req, res) => {
  try {
    // ফর্ম থেকে আসা ডাটা
    const { 
      items, 
      totalAmount, 
      vendorEmail, 
      deliveryDate, 
      deliveryAddress, 
      specialInstructions 
    } = req.body;

    if (!items || items.length === 0) {
      return res.status(400).send({ message: "Order items are required" });
    }

    const newOrder = {
      items, // [{ id: ..., name: ..., price: ..., quantity: 1 }]
      totalAmount,
      vendorEmail,
      customerEmail: req.user.email,
      customerName: req.user.name,
      deliveryDate,
      deliveryAddress,
      specialInstructions,
      status: "pending", // শুরুতে পেন্ডিং
      createdAt: new Date(),
    };

    const result = await orderCollection.insertOne(newOrder);
    res.status(201).send({ success: true, message: "Order placed successfully", result });
  } catch (err) {
    res.status(500).send({ message: "Failed to place order", error: err.message });
  }
});

// Get Customer's Own Orders
app.get("/orders/customer/:email", verifyToken, async (req, res) => {
  try {
    if (req.user.email !== req.params.email) {
      return res.status(403).send({ message: "Access denied." });
    }
    const orders = await orderCollection
      .find({ customerEmail: req.params.email })
      .sort({ createdAt: -1 })
      .toArray();
    res.send(orders);
  } catch (err) {
    res.status(500).send({ message: "Failed to fetch orders", error: err.message });
  }
});

// Get Vendor's Orders
app.get("/orders/vendor/:email", verifyToken, async (req, res) => {
  try {
    if (req.user.email !== req.params.email) {
      return res.status(403).send({ message: "Access denied." });
    }
    const orders = await orderCollection
      .find({ vendorEmail: req.params.email })
      .sort({ createdAt: -1 })
      .toArray();
    res.send(orders);
  } catch (err) {
    res.status(500).send({ message: "Failed to fetch orders", error: err.message });
  }
});

// Update Order Status (Vendor Accept/Reject)
app.patch("/orders/:id/status", verifyToken, async (req, res) => {
  try {
    const { status } = req.body; // "accepted" অথবা "rejected"
    if (!["accepted", "rejected"].includes(status)) {
      return res.status(400).send({ message: "Invalid status" });
    }

    const result = await orderCollection.updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { status, updatedAt: new Date() } }
    );
    res.send({ success: true, message: `Order ${status}`, result });
  } catch (err) {
    res.status(500).send({ message: "Failed to update order status", error: err.message });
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
// Reject Menu Item (Admin Only)
app.patch("/menu-items/:id/reject", verifyAdmin, async (req, res) => {
  try {
    const id = req.params.id;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: "Invalid Menu Item ID" });
    }

    const result = await menuItemCollection.updateOne(
      { 
        _id: new ObjectId(id), 
        status: "pending" // <-- এই লাইনটা নতুন যোগ করো
      },
      { $set: { status: "rejected", rejectedAt: new Date() } },
    );

    if (result.matchedCount === 0) {
      return res.status(404).send({ message: "Pending menu item not found" });
    }

    res.send({ success: true, message: "Menu item rejected successfully", result });
  } catch (err) {
    res.status(500).send({ message: "Failed to reject menu item", error: err.message });
  }
});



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

// ⬇️ এখানে নতুন কোডটা বসাও ⬇️

// Admin Dashboard Stats
app.get("/admin/stats", verifyAdmin, async (req, res) => {
  try {
    // ১. মোট ভেন্ডর
    const totalVendors = await userCollection.countDocuments({ role: "vendor" });

    // ২. মোট কাস্টমার
    const totalCustomers = await userCollection.countDocuments({ role: "customer" });

    // ৩. মোট মেনু আইটেম
    const totalMenuItems = await menuItemCollection.countDocuments({});

    // ৪. মোট ট্রানজেকশন
    const totalTransactions = await paymentCollection.countDocuments({});

    // ৫. সাম্প্রতিক সাবমিট করা আইটেম (Pending)
    const recentItems = await menuItemCollection
      .find({ status: "pending" })
      .sort({ createdAt: -1 })
      .limit(5) // সর্বশেষ ৫টি
      .toArray();

    res.send({
      totalVendors,
      totalCustomers,
      totalMenuItems,
      totalTransactions,
      recentItems,
    });
  } catch (err) {
    res.status(500).send({ message: "Failed to fetch admin stats", error: err.message });
  }
});

// ⬆️ নতুন কোড শেষ ⬆️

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
app.get("/payments", verifyAdmin, async (req, res) => {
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


// Get All Users (Admin Only)
app.get("/admin/users", verifyAdmin, async (req, res) => {
  try {
    const users = await userCollection
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).send(users);
  } catch (err) {
    res.status(500).send({
      message: "Failed to fetch users",
      error: err.message,
    });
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