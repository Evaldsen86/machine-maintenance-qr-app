# 🎯 Preview Without Admin Access - Quick Guide

> These accounts work only in local demo mode (`npm run demo`). They are disabled in production builds and whenever `VITE_API_URL` is set.

## ✅ YES! You can preview without admin access!

Your app has **mock user accounts** that let you test different user roles.

---

## 🚀 Quick Start (3 Steps)

### Step 1: Open the App
Go to: **`http://localhost:8081``**

### Step 2: Log In with Test Account
Use any of these emails (password doesn't matter - use anything):

| Role | Email | What You Can Do |
|------|-------|----------------|
| **Mechanic** | `mette@example.com` | View/edit machines, add service records, manage tasks |
| **Driver** | `anders@example.com` | View machines, mark lubrication |
| **Technician** | `peter@example.com` | Similar to mechanic |
| **Blacksmith** | `soren@example.com` | Add service records |
| **Guest** | `guest@example.com` | View-only access |

### Step 3: Enter Any Password
Since it's mock data, **any password works**! Just type something like `test123`

---

## 📱 Alternative: Use QR Scanner (No Login Needed!)

Anonymous visitors can only open the public QR page served by the backend. See `docs/PUBLIC_QR_ACCESS_DESIGN.md`. Internal machine pages require login.

---

## 🎨 What You'll See

Once logged in with a non-admin account, you can:
- ✅ View the dashboard
- ✅ See all machines
- ✅ View machine details
- ✅ See service history
- ✅ Add tasks (if you're mechanic/technician)
- ✅ Add service records (if you have permission)
- ❌ **Cannot** access: User Management, Settings, Add Machine (admin only)

---

## 🔑 Full Admin Access (If Needed)

Use the demo administrator `lars@example.com`. The previously published credential has been removed. It remains in git history, so the owner must rotate that password everywhere it was used.

---

## 💡 Pro Tip

Try logging in with different accounts to see how the UI changes based on user permissions!

