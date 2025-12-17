import validator from 'validator'
import bcrypt from 'bcrypt'
import jwt from 'jsonwebtoken'
import { v2 as cloudinary } from 'cloudinary'
import Razorpay from 'razorpay'

import userModel from "../models/userModel.js"
import doctorModel from "../models/doctorModel.js"
import appointmentModel from "../models/appointmentModel.js"

// ================= REGISTER USER =================
const registerUser = async (req, res) => {
  try {
    const { name, email, password } = req.body

    if (!name || !email || !password) {
      return res.status(400).json({ success: false, message: "Missing details" })
    }

    if (!validator.isEmail(email)) {
      return res.status(400).json({ success: false, message: "Invalid email" })
    }

    if (password.length < 8) {
      return res.status(400).json({ success: false, message: "Password must be at least 8 characters" })
    }

    const existingUser = await userModel.findOne({ email })
    if (existingUser) {
      return res.status(409).json({ success: false, message: "User already exists" })
    }

    const hashedPassword = await bcrypt.hash(password, 10)

    const user = await userModel.create({
      name,
      email,
      password: hashedPassword
    })

    const token = jwt.sign(
      { id: user._id },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    )

    res.status(201).json({ success: true, token })

  } catch (error) {
    console.error("REGISTER ERROR:", error)
    res.status(500).json({ success: false, message: "Server error" })
  }
}

// ================= LOGIN USER =================
const loginUser = async (req, res) => {
  try {
    const { email, password } = req.body

    const user = await userModel.findOne({ email })
    if (!user) {
      return res.status(404).json({ success: false, message: "User does not exist" })
    }

    const isMatch = await bcrypt.compare(password, user.password)
    if (!isMatch) {
      return res.status(401).json({ success: false, message: "Invalid credentials" })
    }

    const token = jwt.sign(
      { id: user._id },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    )

    res.json({ success: true, token })

  } catch (error) {
    console.error(error)
    res.status(500).json({ success: false, message: "Server error" })
  }
}

// ================= GET PROFILE =================
const getProfile = async (req, res) => {
  try {
    const userData = await userModel.findById(req.userId).select("-password")
    res.json({ success: true, userData })
  } catch (error) {
    console.error(error)
    res.status(500).json({ success: false, message: "Server error" })
  }
}

// ================= UPDATE PROFILE =================
const updateProfile = async (req, res) => {
  try {
    const { name, phone, address, dob, gender } = req.body
    const imageFile = req.file

    if (!name || !phone || !dob || !gender) {
      return res.status(400).json({ success: false, message: "Missing required fields" })
    }

    const updateData = {
      name,
      phone,
      dob,
      gender,
      address: address ? JSON.parse(address) : {}
    }

    if (imageFile) {
      const uploadResult = await cloudinary.uploader.upload(imageFile.path, {
        resource_type: "image"
      })
      updateData.image = uploadResult.secure_url
    }

    await userModel.findByIdAndUpdate(req.userId, updateData)
    res.json({ success: true, message: "Profile updated successfully" })

  } catch (error) {
    console.error(error)
    res.status(500).json({ success: false, message: "Server error" })
  }
}

// ================= BOOK APPOINTMENT =================
const bookAppointment = async (req, res) => {
  try {
    const { docId, slotDate, slotTime } = req.body

    const doctor = await doctorModel.findById(docId).select("-password")
    if (!doctor || doctor.available === false) {
      return res.status(400).json({ success: false, message: "Doctor not available" })
    }

    const slotsBooked = doctor.slots_booked || {}

    if (slotsBooked[slotDate]?.includes(slotTime)) {
      return res.status(400).json({ success: false, message: "Slot not available" })
    }

    slotsBooked[slotDate] = slotsBooked[slotDate] || []
    slotsBooked[slotDate].push(slotTime)

    const userData = await userModel.findById(req.userId).select("-password")

    const appointment = await appointmentModel.create({
      userId: req.userId,
      docId,
      userData,
      docData: doctor,
      amount: doctor.fees,
      slotDate,
      slotTime,
      date: Date.now()
    })

    await doctorModel.findByIdAndUpdate(docId, { slots_booked: slotsBooked })

    res.json({ success: true, message: "Appointment booked", appointment })

  } catch (error) {
    console.error(error)
    res.status(500).json({ success: false, message: "Server error" })
  }
}

// ================= LIST APPOINTMENTS =================
const listAppointment = async (req, res) => {
  try {
    const appointments = await appointmentModel.find({ userId: req.userId })
    res.json({ success: true, appointments })
  } catch (error) {
    console.error(error)
    res.status(500).json({ success: false, message: "Server error" })
  }
}

// ================= CANCEL APPOINTMENT =================
const cancelAppointment = async (req, res) => {
  try {
    const { appointmentId } = req.body

    const appointment = await appointmentModel.findById(appointmentId)
    if (!appointment) {
      return res.status(404).json({ success: false, message: "Appointment not found" })
    }

    if (appointment.userId.toString() !== req.userId) {
      return res.status(403).json({ success: false, message: "Unauthorized action" })
    }

    appointment.cancelled = true
    await appointment.save()

    const doctor = await doctorModel.findById(appointment.docId)
    doctor.slots_booked[appointment.slotDate] =
      doctor.slots_booked[appointment.slotDate].filter(
        t => t !== appointment.slotTime
      )

    await doctor.save()

    res.json({ success: true, message: "Appointment cancelled" })

  } catch (error) {
    console.error(error)
    res.status(500).json({ success: false, message: "Server error" })
  }
}

// ================= RAZORPAY PAYMENT =================
const paymentRazorpay = async (req, res) => {
  try {
    const { appointmentId } = req.body

    const appointment = await appointmentModel.findById(appointmentId)
    if (!appointment || appointment.cancelled) {
      return res.status(400).json({ success: false, message: "Invalid appointment" })
    }

    const razorpay = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET
    })

    const order = await razorpay.orders.create({
      amount: appointment.amount * 100,
      currency: "INR",
      receipt: appointmentId
    })

    res.json({ success: true, order })

  } catch (error) {
    console.error(error)
    res.status(500).json({ success: false, message: "Server error" })
  }
}

const verifyRazorpay = async (req, res) => {
  try {
    const { razorpay_order_id } = req.body

    const razorpay = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET
    })

    const order = await razorpay.orders.fetch(razorpay_order_id)

    if (order.status === "paid") {
      await appointmentModel.findByIdAndUpdate(order.receipt, { payment: true })
      return res.json({ success: true, message: "Payment successful" })
    }

    res.status(400).json({ success: false, message: "Payment not completed" })

  } catch (error) {
    console.error(error)
    res.status(500).json({ success: false, message: "Server error" })
  }
}

export {
  registerUser,
  loginUser,
  getProfile,
  updateProfile,
  bookAppointment,
  listAppointment,
  cancelAppointment,
  paymentRazorpay,
  verifyRazorpay
}
