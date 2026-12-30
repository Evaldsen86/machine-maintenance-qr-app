# Test Credentials - Preview Without Admin Access

> These accounts work only in local demo mode (`npm run demo`). They are disabled in production builds and whenever `VITE_API_URL` is set.

## 🎯 Quick Preview Options

### Option 1: Use Mock User Accounts (No Admin Required)

You can log in with these test accounts to see different user roles:

#### **Driver Account** (Limited Access)
- **Email:** `anders@example.com`
- **Password:** (any password works - it's mock data)
- **Access:** Can view machines, mark lubrication, add notes

#### **Mechanic Account** (More Access)
- **Email:** `mette@example.com`
- **Password:** (any password works)
- **Access:** Can view/edit machines, add service records, manage tasks

#### **Technician Account**
- **Email:** `peter@example.com`
- **Password:** (any password works)
- **Access:** Similar to mechanic, can add service records

#### **Blacksmith Account**
- **Email:** `soren@example.com`
- **Password:** (any password works)
- **Access:** Can add service records and lubrication

#### **Guest Account** (View Only)
- **Email:** `guest@example.com`
- **Password:** (any password works)
- **Access:** View-only access

---

### Option 2: Admin Account (Full Access)

Use the demo administrator `lars@example.com`. The previously published credential has been removed. It remains in git history, so the owner must rotate that password everywhere it was used.

---

### Option 3: Public QR Scanner (No Login Required)

Anonymous visitors can only open the public QR page served by the backend. See `docs/PUBLIC_QR_ACCESS_DESIGN.md`. Internal machine pages require login.

---

## 🚀 How to Test Different User Roles

1. **Open the app:** `http://localhost:8081`
2. **Log in** with any of the test emails above
3. **Use any password** (the mock system accepts any password for these emails)
4. **Explore** the dashboard and see what features are available for that role

---

## 📝 Note

The authentication system uses **mock data**, so:
- Any password works for the test emails
- User roles determine what you can see/do
- Data is stored in browser localStorage (clears on browser clear)

---

## 🔍 What Each Role Can Do

| Role | View Machines | Edit Machines | Add Service | Add Tasks | Manage Users |
|------|--------------|---------------|-------------|-----------|--------------|
| Guest | ✅ | ❌ | ❌ | ❌ | ❌ |
| Driver | ✅ | ❌ | ❌ | ❌ | ❌ |
| Mechanic | ✅ | ✅ | ✅ | ✅ | ❌ |
| Technician | ✅ | ✅ | ✅ | ✅ | ❌ |
| Blacksmith | ✅ | ✅ | ✅ | ❌ | ❌ |
| Admin | ✅ | ✅ | ✅ | ✅ | ✅ |

