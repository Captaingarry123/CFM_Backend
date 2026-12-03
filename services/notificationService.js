const nodemailer = require('nodemailer');
const whatsappService = require('./whatsappService');
const Notification = require('../models/Notification');

// Normalize Gmail App Password (remove spaces - Gmail accepts with or without)
const getEmailPass = () => (process.env.EMAIL_PASS || '').toString().replace(/\s/g, '');

// SMTP: send from .env EMAIL_USER (cfmlogistics157@gmail.com) using Gmail SMTP
function getTransporter() {
  const user = (process.env.EMAIL_USER || '').trim() || 'cfmlogistics157@gmail.com';
  const pass = getEmailPass();
  if (!user.includes('@') || !pass) {
    console.warn('[EMAIL] EMAIL_USER or EMAIL_PASS missing in .env – emails will fail. Use Gmail App Password for EMAIL_PASS.');
  }
  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user, pass },
    connectionTimeout: 10000,
  });
}
//
// No-reply email address format
const getNoReplyEmail = () => {
  const emailUser = process.env.EMAIL_USER || 'your-email@gmail.com';
  // If EMAIL_USER is a Gmail address, use it but format as "CFM Group <email>"
  // For custom domains, use noreply@domain
  if (emailUser.includes('@gmail.com')) {
    return `"CFM Group" <${emailUser}>`;
  } else {
    // Extract domain from email
    const domain = emailUser.split('@')[1] || 'cfmgroup.com';
    return `"CFM Group" <noreply@${domain}>`;
  }
};

// Create in-app notification
const createNotification = async (notificationData) => {
  try {
    console.log('[CREATE NOTIFICATION] Creating notification with data:', {
      recipientType: notificationData.recipientType,
      recipientId: notificationData.recipientId,
      type: notificationData.type,
      title: notificationData.title
    });

    const notification = new Notification(notificationData);
    const savedNotification = await notification.save();

    console.log('[CREATE NOTIFICATION] Notification created successfully:', {
      id: savedNotification._id,
      recipientType: savedNotification.recipientType,
      recipientId: savedNotification.recipientId,
      type: savedNotification.type
    });

    return savedNotification;
  } catch (error) {
    console.error('[CREATE NOTIFICATION] Error creating notification:', error);
    console.error('[CREATE NOTIFICATION] Error details:', {
      message: error.message,
      name: error.name,
      code: error.code,
      errors: error.errors
    });
    throw error;
  }
};

// Send notification email when a contact form is submitted from the public site
const sendContactFormNotification = async (contactData) => {
  try {
    const { fullName, companyName, email, message } = contactData || {};

    if (!fullName || !email || !message) {
      console.error('[CONTACT EMAIL] Missing required fields:', {
        hasFullName: !!fullName,
        hasEmail: !!email,
        hasMessage: !!message,
      });
      throw new Error('Missing required contact form fields');
    }

    if (!process.env.EMAIL_USER || !getEmailPass()) {
      console.error('[CONTACT EMAIL] EMAIL_USER or EMAIL_PASS not set in environment variables');
      throw new Error('Email configuration is missing');
    }

    const adminRecipient = process.env.ADMIN_EMAIL || process.env.EMAIL_USER;

    const mailOptions = {
      from: getNoReplyEmail(),
      to: adminRecipient,
      replyTo: email,
      subject: `New Contact Form Submission - ${fullName}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
          <h2 style="color: #00AADB; margin-bottom: 16px;">New Contact Form Submission</h2>
          <p style="margin: 0 0 12px 0;">You have received a new message from the website contact form.</p>
          <div style="background-color: #f9fafb; padding: 16px; border-radius: 8px; margin-bottom: 16px; border: 1px solid #e5e7eb;">
            <p style="margin: 0 0 8px 0;"><strong>Name:</strong> ${fullName}</p>
            ${companyName ? `<p style="margin: 0 0 8px 0;"><strong>Company:</strong> ${companyName}</p>` : ''}
            <p style="margin: 0 0 8px 0;"><strong>Email:</strong> ${email}</p>
          </div>
          <div style="background-color: #ffffff; padding: 16px; border-radius: 8px; border: 1px solid #e5e7eb;">
            <p style="margin: 0 0 8px 0;"><strong>Message:</strong></p>
            <p style="margin: 0; white-space: pre-wrap; line-height: 1.5;">${message}</p>
          </div>
          <p style="margin-top: 16px; font-size: 12px; color: #6b7280;">This email was generated automatically from the website contact form.</p>
        </div>
      `,
    };

    const result = await getTransporter().sendMail(mailOptions);
    console.log('[CONTACT EMAIL] Contact form email sent successfully', {
      messageId: result.messageId,
      accepted: result.accepted,
      rejected: result.rejected,
    });

    return result;
  } catch (error) {
    console.error('[CONTACT EMAIL] Error sending contact form email:', error.message);
    console.error('[CONTACT EMAIL] Code:', error.code, '| Response:', error.response);
    throw error;
  }
};

// Send the fixed $159 Crewdex invoice (table format) TO the work email filled in the form.
// FROM: .env EMAIL_USER (e.g. cfmlogistics157@gmail.com), using EMAIL_PASS for SMTP. We never send from Razorpay.
const sendConsultationBookingConfirmation = async (consultation) => {
  try {
    const raw = consultation && (consultation.toObject ? consultation.toObject() : consultation);
    const workEmail = raw && typeof raw.workEmail === 'string' ? raw.workEmail.trim() : '';
    if (!workEmail) {
      console.error('[CONSULTATION EMAIL] Missing workEmail', { hasConsultation: !!consultation });
      return;
    }

    const fullName = raw.fullName || 'Client';
    const consultationId = raw.consultationId || '';
    const preferredDate = raw.preferredDate || '';
    const preferredTime = raw.preferredTime || '';
    const timezone = raw.timezone || '';
    const razorpayOrderId = raw.razorpayOrderId || '';
    const razorpayPaymentId = raw.razorpayPaymentId || '';

    // Invoice No = 8-char consultation ID
    const invoiceNumber = consultationId || 'CONSULTATION-ID';

    // Fixed $159 only — never use Razorpay/payment amount. User pays ₹1 or any amount, we always send this same $159 invoice from cfmlogistics157@gmail.com.
    const formattedAmount = '159.00';

    const today = new Date();
    const formattedDate = today.toLocaleDateString('en-AU', {
      day: '2-digit',
      month: 'long',
      year: 'numeric'
    });

    // Always send the fixed $159 invoice to the customer's work email
    const isDemoPayment =
      razorpayOrderId === 'DEMO_ORDER' ||
      razorpayPaymentId === 'DEMO_PAYMENT';
    const toAddress = isDemoPayment ? (process.env.EMAIL_USER || workEmail) : workEmail;

    // MUST send from cfmlogistics157@gmail.com only (EMAIL_USER). We never send from Razorpay (no-reply@razorpay.com).
    const fromEmail = (process.env.EMAIL_USER || '').trim() || 'cfmlogistics157@gmail.com';
    if (!fromEmail.includes('@')) {
      console.error('[CONSULTATION EMAIL] EMAIL_USER not set or invalid; invoice not sent. Set EMAIL_USER=cfmlogistics157@gmail.com in .env');
      throw new Error('EMAIL_USER not set');
    }
    if (!getEmailPass()) {
      console.error('[CONSULTATION EMAIL] EMAIL_PASS not set; cannot send invoice. Set EMAIL_PASS (Gmail App Password) in .env');
      throw new Error('EMAIL_PASS not set');
    }

    const preferredTimeLabel = preferredTime ? `Preferred Time: ${preferredTime}${(timezone || 'UTC').trim() ? ` (${(timezone || 'UTC').trim()})` : ''}` : '';
    const preferredDateLabel = preferredDate ? `Preferred Date: ${preferredDate}` : '';

    const mailOptions = {
      from: `"Crewdex" <${fromEmail}>`,
      to: toAddress,
      replyTo: process.env.ADMIN_EMAIL || 'admin@charterfleetmarine.com.au',
      subject: 'Invoice & Booking Confirmation – Maritime Expert Consultation',
      text: [
        'Crewdex – powered by Charter Fleet Marine | www.crewdex.com.au',
        '',
        'INVOICE – Consultation Services',
        '',
        'Billed To',
        fullName,
        workEmail,
        preferredDateLabel,
        preferredTimeLabel,
        '',
        `Invoice No: ${invoiceNumber} | Date: ${formattedDate} | Due: Upon Receipt`,
        '',
        'DESCRIPTION | QTY | UNIT PRICE | AMOUNT',
        'Consultation Fee — Maritime Expert Session | 1 | $159.00 USD | $159.00',
        '1 Hr 30 Min — Private Expert Consultation | 1 | Included | —',
        'BONUS: 30-Min Follow-Up Strategy Session | 1 | FREE | $0.00',
        'Professional Recommendations | 1 | Included | —',
        '',
        `Subtotal: $${formattedAmount} USD | Tax: $0.00`,
        `TOTAL DUE: $${formattedAmount} USD`,
        '',
        'Crewdex powered by Charter Fleet Marine | www.crewdex.com.au',
        'This invoice was generated electronically and is valid without a physical signature.',
      ].filter(Boolean).join('\n'),
      html: `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="UTF-8" />
          <title>Crewdex – Invoice</title>
        </head>
        <body style="margin:0;padding:0;background-color:#f4f6f8;font-family:Arial,sans-serif;">
          <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f6f8;padding:24px 0;">
            <tr>
              <td align="center">
                <table width="640" cellpadding="0" cellspacing="0" style="background-color:#ffffff;border-radius:4px;overflow:hidden;">
                  <tr>
                    <td style="padding:24px 32px 16px 32px;border-bottom:4px solid #00A4B8;">
                      <table width="100%" cellpadding="0" cellspacing="0">
                        <tr>
                          <td align="left" style="color:#0086a9;font-size:24px;font-weight:bold;">
                            Crewdex
                          </td>
                          <td align="right" style="font-size:11px;color:#6b7280;">
                            powered by Charter Fleet Marine<br/>
                            <a href="https://www.crewdex.com.au" style="color:#0ea5e9;text-decoration:none;">www.crewdex.com.au</a>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <tr>
                    <td style="padding:24px 32px 8px 32px;background-color:#00A4B8;color:#ffffff;">
                      <div style="font-size:22px;font-weight:bold;letter-spacing:0.04em;">INVOICE</div>
                      <div style="font-size:13px;margin-top:4px;">Consultation Services</div>
                    </td>
                  </tr>

                  <tr>
                    <td style="padding:16px 32px 8px 32px;">
                      <table width="100%" cellpadding="0" cellspacing="0" style="font-size:12px;color:#374151;">
                        <tr>
                          <td align="left" style="vertical-align:top;">
                            <div style="font-size:12px;color:#6b7280;margin-bottom:4px;">Billed To</div>
                            <div style="font-size:14px;font-weight:bold;">${fullName}</div>
                            <div style="margin-top:2px;">${workEmail}</div>
                            ${preferredDateLabel || preferredTimeLabel ? `
                              <div style="margin-top:6px;font-size:12px;color:#4b5563;">
                                ${preferredDateLabel ? preferredDateLabel + '<br/>' : ''}
                                ${preferredTimeLabel ? preferredTimeLabel + '<br/>' : ''}
                              </div>
                            ` : ''}
                          </td>
                          <td align="right" style="vertical-align:top;">
                            <table cellpadding="0" cellspacing="0" style="font-size:12px;color:#374151;">
                              <tr>
                                <td align="right" style="padding:2px 8px;color:#6b7280;">Invoice No:</td>
                                <td align="right" style="padding:2px 0;font-weight:bold;color:#0f172a;">${invoiceNumber}</td>
                              </tr>
                              <tr>
                                <td align="right" style="padding:2px 8px;color:#6b7280;">Date:</td>
                                <td align="right" style="padding:2px 0;">${formattedDate}</td>
                              </tr>
                              <tr>
                                <td align="right" style="padding:2px 8px;color:#6b7280;">Due:</td>
                                <td align="right" style="padding:2px 0;font-weight:bold;color:#16a34a;">Upon Receipt</td>
                              </tr>
                            </table>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <tr>
                    <td style="padding:12px 32px 0 32px;">
                      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px;">
                        <tr style="background-color:#0593aa;color:#ffffff;font-weight:bold;">
                          <td style="padding:10px 12px;">DESCRIPTION</td>
                          <td align="center" style="padding:10px 12px;width:60px;">QTY</td>
                          <td align="right" style="padding:10px 12px;width:110px;">UNIT PRICE</td>
                          <td align="right" style="padding:10px 12px;width:110px;">AMOUNT</td>
                        </tr>

                        <tr style="border-bottom:1px solid #e5e7eb;">
                          <td style="padding:10px 12px;">
                            <div style="font-weight:bold;color:#111827;">Consultation Fee — Maritime Expert Session</div>
                            <div style="font-size:12px;color:#6b7280;margin-top:2px;">Comprehensive advisory for ambitious maritime leaders</div>
                          </td>
                          <td align="center" style="padding:10px 12px;">1</td>
                          <td align="right" style="padding:10px 12px;">$${formattedAmount} USD</td>
                          <td align="right" style="padding:10px 12px;color:#0f766e;font-weight:bold;">$${formattedAmount}</td>
                        </tr>

                        <tr style="border-bottom:1px solid #e5e7eb;">
                          <td style="padding:10px 12px;">
                            <div style="font-weight:bold;color:#111827;">1 Hr 30 Min — Private Expert Consultation</div>
                            <div style="font-size:12px;color:#6b7280;margin-top:2px;">Private 1-on-1 session with personalized career guidance &amp; pathway strategic planning</div>
                          </td>
                          <td align="center" style="padding:10px 12px;">1</td>
                          <td align="right" style="padding:10px 12px;">Included</td>
                          <td align="right" style="padding:10px 12px;">—</td>
                        </tr>

                        <tr style="border-bottom:1px solid #e5e7eb;">
                          <td style="padding:10px 12px;">
                            <div style="font-weight:bold;color:#111827;">BONUS: 30-Min Follow-Up Strategy Session</div>
                            <div style="font-size:12px;color:#6b7280;margin-top:2px;">Complimentary follow-up strategy session — On Us</div>
                          </td>
                          <td align="center" style="padding:10px 12px;">1</td>
                          <td align="right" style="padding:10px 12px;">FREE</td>
                          <td align="right" style="padding:10px 12px;color:#16a34a;font-weight:bold;">$0.00</td>
                        </tr>

                        <tr style="border-bottom:1px solid #e5e7eb;">
                          <td style="padding:10px 12px;">
                            <div style="font-weight:bold;color:#111827;">Professional Recommendations</div>
                            <div style="font-size:12px;color:#6b7280;margin-top:2px;">Tailored written recommendations following your consultation</div>
                          </td>
                          <td align="center" style="padding:10px 12px;">1</td>
                          <td align="right" style="padding:10px 12px;">Included</td>
                          <td align="right" style="padding:10px 12px;">—</td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <tr>
                    <td style="padding:16px 32px 24px 32px;">
                      <table width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;">
                        <tr>
                          <td></td>
                          <td align="right" style="width:220px;">
                            <table width="100%" cellpadding="0" cellspacing="0">
                              <tr>
                                <td align="right" style="padding:4px 8px;color:#4b5563;">Subtotal:</td>
                                <td align="right" style="padding:4px 0;color:#111827;">$${formattedAmount} USD</td>
                              </tr>
                              <tr>
                                <td align="right" style="padding:4px 8px;color:#4b5563;">Tax:</td>
                                <td align="right" style="padding:4px 0;">$0.00</td>
                              </tr>
                              <tr>
                                <td colspan="2" style="padding-top:8px;">
                                  <div style="background-color:#059669;color:#ffffff;font-weight:bold;padding:10px 12px;border-radius:4px;text-align:right;">
                                    TOTAL DUE:&nbsp;&nbsp;$${formattedAmount} USD
                                  </div>
                                </td>
                              </tr>
                            </table>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <tr>
                    <td style="border-top:1px solid #e5e7eb;padding:16px 32px 20px 32px;font-size:11px;color:#6b7280;text-align:center;">
                      <span style="color:#0086a9;font-weight:bold;">Crewdex</span>
                      &nbsp;powered by Charter Fleet Marine&nbsp; | &nbsp;
                      <a href="https://www.crewdex.com.au" style="color:#0ea5e9;text-decoration:none;">www.crewdex.com.au</a>
                      <br/>
                      This invoice was generated electronically and is valid without a physical signature.
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </body>
        </html>
      `
    };

    console.log('[CONSULTATION EMAIL] Sending to:', toAddress, '| From:', fromEmail);
    const transporter = getTransporter();
    const result = await transporter.sendMail(mailOptions);
    console.log('[CONSULTATION EMAIL] Invoice sent successfully from', fromEmail, 'to', toAddress, '| messageId:', result.messageId);
  } catch (error) {
    console.error('[CONSULTATION EMAIL] SMTP/email failed:', error.message);
    console.error('[CONSULTATION EMAIL] Code:', error.code || 'N/A', '| Response:', error.response || 'N/A');
    if (error.message && (error.message.includes('Invalid login') || error.message.includes('Username and Password'))) {
      console.error('[CONSULTATION EMAIL] Fix: Use Gmail App Password (not regular password). Google Account → Security → 2-Step Verification → App passwords.');
    }
    throw error;
  }
};

// Send notification to admin (ADMIN_EMAIL) when a new consultation is booked
const sendConsultationBookingAdminNotification = async (consultation) => {
  try {
    const raw = consultation && (consultation.toObject ? consultation.toObject() : consultation);
    if (!raw) return;
    const adminTo = process.env.ADMIN_EMAIL || process.env.EMAIL_USER;
    if (!adminTo || !adminTo.includes('@')) return;
    const fullName = raw.fullName || '—';
    const workEmail = raw.workEmail || '—';
    const consultationId = raw.consultationId || '—';
    const preferredDate = raw.preferredDate || '—';
    const preferredTime = raw.preferredTime || '—';
    const timezone = raw.timezone || '';
    const phone = raw.phone || '—';
    const mailOptions = {
      from: getNoReplyEmail(),
      to: adminTo,
      replyTo: adminTo,
      subject: `New Consultation Booking – ${fullName} (${consultationId})`,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:560px;">
          <h2 style="color:#0086a9;">New consultation booked</h2>
          <p><strong>Consultation ID:</strong> ${consultationId}</p>
          <p><strong>Name:</strong> ${fullName}</p>
          <p><strong>Work email:</strong> ${workEmail}</p>
          <p><strong>Phone:</strong> ${phone}</p>
          <p><strong>Preferred:</strong> ${preferredDate} ${preferredTime}${timezone ? ` (${timezone})` : ''}</p>
          <p style="color:#6b7280;font-size:12px;">Invoice was sent automatically to the customer's work email.</p>
        </div>
      `,
    };
    await getTransporter().sendMail(mailOptions);
    console.log('[CONSULTATION ADMIN] Notification sent to', adminTo);
  } catch (err) {
    console.error('[CONSULTATION ADMIN] Error sending admin notification:', err?.message || err);
  }
};

// Send notification email to admin when new crew registers
const sendNewCrewNotification = async (crewData) => {
  try {
    // Create in-app notifications for all admins
    try {
      const Admin = require('../models/Admin');
      const admins = await Admin.find({ isActive: true });

      // Notify all admins
      for (const admin of admins) {
        await createNotification({
          recipientType: 'admin',
          recipientId: admin._id,
          recipientModel: 'Admin',
          type: 'crew_registration',
          title: 'New Crew Registration',
          message: `${crewData.fullName} (${crewData.rank}) has submitted a new registration application`,
          relatedId: crewData._id,
          relatedType: 'crew',
          priority: 'high',
          actionUrl: `/admin/crew`,
          metadata: {
            crewId: crewData._id,
            crewName: crewData.fullName,
            crewRank: crewData.rank,
            crewEmail: crewData.email
          }
        });
      }
      console.log('In-app notifications created for all admins');
    } catch (notificationError) {
      console.error('Error creating in-app notifications:', notificationError);
    }

    const mailOptions = {
      from: getNoReplyEmail(),
      to: process.env.ADMIN_EMAIL || 'admin@captaincary.com',
      replyTo: process.env.ADMIN_EMAIL || 'admin@captaincary.com',
      subject: `🚢 New Crew Registration - ${crewData.fullName}`,
      html: `
        <!DOCTYPE html>
        <html>
        <head>
            <title>CFM Group - New Crew Registration</title>
            <style>
                body { font-family: Arial, sans-serif; margin: 0; padding: 20px; background-color: #f8fafc; }
                .container { max-width: 600px; margin: 0 auto; background: white; border-radius: 10px; box-shadow: 0 4px 6px rgba(0,0,0,0.1); overflow: hidden; }
                .header { background: linear-gradient(135deg, #3B82F6, #1D4ED8); color: white; padding: 30px; text-align: center; }
                .header h1 { margin: 0; font-size: 28px; font-weight: bold; }
                .content { padding: 30px; }
                .crew-details { background: #f8fafc; padding: 20px; border-radius: 8px; margin: 20px 0; }
                .detail-row { display: flex; margin-bottom: 10px; padding: 8px 0; border-bottom: 1px solid #e5e7eb; }
                .detail-row:last-child { border-bottom: none; }
                .label { font-weight: bold; color: #374151; width: 120px; flex-shrink: 0; }
                .value { color: #1f2937; flex: 1; }
                .action-button { display: inline-block; background: linear-gradient(135deg, #10B981, #059669); color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold; margin: 20px 0; }
                .footer { background: #f3f4f6; padding: 20px; text-align: center; color: #6b7280; font-size: 14px; }
            </style>
        </head>
        <body>
            <div class="container">
                <div class="header">
                    <h1>🚢 CFM GroupMaritime Services</h1>
                    <h2>New Crew Registration Alert</h2>
                </div>
                <div class="content">
                    <div class="crew-details">
                        <h3 style="margin-top: 0; color: #1f2937;">👤 Crew Information</h3>
                        <div class="detail-row">
                            <span class="label">Name:</span>
                            <span class="value">${crewData.fullName}</span>
                        </div>
                        <div class="detail-row">
                            <span class="label">Email:</span>
                            <span class="value">${crewData.email}</span>
                        </div>
                        <div class="detail-row">
                            <span class="label">Phone:</span>
                            <span class="value">${crewData.phone}</span>
                        </div>
                        <div class="detail-row">
                            <span class="label">Rank:</span>
                            <span class="value">${crewData.rank}</span>
                        </div>
                        <div class="detail-row">
                            <span class="label">Nationality:</span>
                            <span class="value">${crewData.nationality}</span>
                        </div>
                        <div class="detail-row">
                            <span class="label">Location:</span>
                            <span class="value">${crewData.currentLocation}</span>
                        </div>
                        <div class="detail-row">
                            <span class="label">Availability:</span>
                            <span class="value">${new Date(crewData.availabilityDate).toLocaleDateString()}</span>
                        </div>
                    </div>
                    <p style="color: #374151; font-size: 16px; line-height: 1.6;">
                        <strong>📋 Action Required:</strong> Please review this crew application in the admin dashboard.
                    </p>
                    <a href="http://localhost:3000/admin/crew" class="action-button">
                        🔍 Review in Admin Panel
                    </a>
                </div>
                <div class="footer">
                    <p><strong>CFM Group Maritime Services</strong></p>
                    <p>Professional Crew Management Solutions</p>
                    <p>Generated on: ${new Date().toLocaleString()}</p>
                </div>
            </div>
        </body>
        </html>
      `
    };

    await getTransporter().sendMail(mailOptions);
    console.log('New crew notification email sent successfully');

    // WhatsApp notification skipped as per requirement
  } catch (error) {
    console.error('Error sending new crew notification email:', error);
  }
};

// Send notification email to admin when client makes a request
const sendClientRequestNotification = async (requestData, requestId) => {
  try {
    // Create in-app notifications for all admins (optimized - parallel processing)
    try {
      const Admin = require('../models/Admin');
      // Only select _id field for faster query
      const admins = await Admin.find({ isActive: true }).select('_id').lean();

      // Create notifications in parallel instead of sequential loop
      const notificationPromises = admins.map(admin =>
        createNotification({
          recipientType: 'admin',
          recipientId: admin._id,
          recipientModel: 'Admin',
          type: 'client_request',
          title: 'New Client Request',
          message: `${requestData.client.companyName} has submitted a ${requestData.requestType} request for ${requestData.crew.fullName} (${requestData.crew.rank})`,
          relatedId: requestId,
          relatedType: 'request',
          priority: requestData.urgency === 'urgent' || requestData.urgency === 'asap' ? 'high' : 'medium',
          actionUrl: `/admin/requests`,
          metadata: {
            requestId: requestId,
            clientId: requestData.client._id,
            crewId: requestData.crew._id,
            requestType: requestData.requestType,
            urgency: requestData.urgency
          }
        }).catch(err => {
          console.error(`Error creating notification for admin ${admin._id}:`, err);
          return null; // Don't fail all notifications if one fails
        })
      );

      await Promise.all(notificationPromises);
      console.log(`In-app notifications created for ${admins.length} admins`);
    } catch (notificationError) {
      console.error('Error creating in-app notifications:', notificationError);
    }

    // Send email (non-blocking - don't fail if email fails)
    const mailOptions = {
      from: getNoReplyEmail(),
      to: process.env.ADMIN_EMAIL || 'admin@captaincary.com',
      replyTo: process.env.ADMIN_EMAIL || 'admin@captaincary.com',
      subject: `New Client Request - ${requestData.requestType}`,
      html: `
        <h2>New Client Request</h2>
        <p>A client has made a new request:</p>
        <ul>
          <li><strong>Client:</strong> ${requestData.client.companyName}</li>
          <li><strong>Contact Person:</strong> ${requestData.client.contactPerson}</li>
          <li><strong>Request Type:</strong> ${requestData.requestType}</li>
          <li><strong>Crew Member:</strong> ${requestData.crew.fullName} (${requestData.crew.rank})</li>
          <li><strong>Urgency:</strong> ${requestData.urgency}</li>
          ${requestData.message ? `<li><strong>Message:</strong> ${requestData.message}</li>` : ''}
        </ul>
        <p>Please review and respond to this request in the admin dashboard.</p>
        <p>Best regards,<br>CFM Group System</p>
      `
    };

    // Don't await email - let it send in background (with timeout protection)
    getTransporter().sendMail(mailOptions).then(() => {
      console.log('Client request notification email sent successfully');
    }).catch(emailError => {
      console.error('Error sending client request notification email (non-blocking):', emailError);
    });

    // WhatsApp notification skipped as per requirement
  } catch (error) {
    console.error('Error sending client request notification:', error);
  }
};

// Send confirmation email to crew member after registration
const sendCrewRegistrationConfirmation = async (crewData) => {
  try {
    // Validate email configuration
    if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
      console.error('[EMAIL] Email configuration missing. EMAIL_USER and EMAIL_PASS must be set in environment variables.');
      return;
    }

    if (!crewData || !crewData.email) {
      console.error('[EMAIL] Crew data or email missing:', { hasCrewData: !!crewData, hasEmail: !!crewData?.email });
      return;
    }

    const crewId = crewData._id || crewData.id;
    if (!crewId) {
      console.error('[EMAIL] Crew ID missing in crewData');
      return;
    }

    const frontendUrl = process.env.FRONTEND_URL || 'https://crewdex.com.au';
    const trackingUrl = `${frontendUrl}/track-application?crewId=${crewId}`;

    console.log('[EMAIL] Preparing email:', {
      to: crewData.email,
      crewId: crewId,
      trackingUrl: trackingUrl
    });

    const mailOptions = {
      from: getNoReplyEmail(),
      to: crewData.email,
      replyTo: process.env.ADMIN_EMAIL || 'admin@charterfleetmarine.com.au',
      subject: 'Registration Confirmation - CFM Group',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
          <h2 style="color: #00AADB;">Registration Confirmed</h2>
          <p>Dear ${crewData.fullName},</p>
          <p>Thank you for registering with CFM Group. Your application has been received and is being reviewed.</p>
          
          <div style="background-color: #f5f5f5; padding: 15px; border-radius: 5px; margin: 20px 0;">
            <p style="margin: 0; font-weight: bold; color: #333;">Your Crew ID:</p>
            <p style="margin: 5px 0 0 0; font-size: 24px; color: #00AADB; font-weight: bold;">${crewId}</p>
          </div>
          
          <p><strong>Application Details:</strong></p>
          <ul style="line-height: 1.8;">
            <li><strong>Name:</strong> ${crewData.fullName}</li>
            <li><strong>Rank:</strong> ${crewData.rank}</li>
            <li><strong>Nationality:</strong> ${crewData.nationality}</li>
            <li><strong>Availability Date:</strong> ${new Date(crewData.availabilityDate).toLocaleDateString()}</li>
          </ul>
          
          <div style="background-color: #e8f4f8; padding: 15px; border-radius: 5px; margin: 20px 0; border-left: 4px solid #00AADB;">
            <p style="margin: 0 0 10px 0; font-weight: bold;">Track Your Application:</p>
            <p style="margin: 0 0 15px 0;">You can track your application status anytime using your Crew ID:</p>
            <a href="${trackingUrl}" style="display: inline-block; background-color: #00AADB; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; font-weight: bold;">Track Application Status</a>
            <p style="margin: 15px 0 0 0; font-size: 12px; color: #666;">Or visit: ${trackingUrl}</p>
          </div>
          
          <p>We will review your application and get back to you soon. You can expect to hear from us within 2-3 business days.</p>
          <p>If you have any questions, please don't hesitate to contact us.</p>
          <p>Best regards,<br>CFM Group Team</p>
          
          <hr style="border: none; border-top: 1px solid #ddd; margin: 20px 0;">
          <p style="font-size: 12px; color: #666; margin: 0;">This is an automated email. Please do not reply to this email.</p>
        </div>
      `
    };

    const result = await getTransporter().sendMail(mailOptions);
    console.log('[EMAIL] Crew registration confirmation email sent successfully');
    console.log('[EMAIL] Email result:', {
      messageId: result.messageId,
      accepted: result.accepted,
      rejected: result.rejected,
      response: result.response
    });
  } catch (error) {
    console.error('[EMAIL] Error sending crew registration confirmation email:', error);
    console.error('[EMAIL] Error details:', {
      message: error.message,
      code: error.code,
      command: error.command,
      response: error.response,
      responseCode: error.responseCode
    });
    // Don't throw - email failure shouldn't break registration
  }
};

// Send notification to client when crew status changes
const sendClientCrewStatusNotification = async (clientData, crewData, status) => {
  try {
    const mailOptions = {
      from: getNoReplyEmail(),
      to: clientData.email,
      replyTo: process.env.ADMIN_EMAIL || 'admin@charterfleetmarine.com.au',
      subject: `Crew Status Update - ${crewData.fullName}`,
      html: `
        <h2>Crew Status Update</h2>
        <p>Dear ${clientData.contactPerson},</p>
        <p>The status of crew member ${crewData.fullName} has been updated:</p>
        <ul>
          <li><strong>Crew Member:</strong> ${crewData.fullName}</li>
          <li><strong>Rank:</strong> ${crewData.rank}</li>
          <li><strong>New Status:</strong> ${status}</li>
          <li><strong>Updated:</strong> ${new Date().toLocaleDateString()}</li>
        </ul>
        <p>You can view the updated profile in your client portal.</p>
        <p>Best regards,<br>CFM Group Team</p>
      `
    };

    await getTransporter().sendMail(mailOptions);
    console.log('Client crew status notification email sent successfully');
  } catch (error) {
    console.error('Error sending client crew status notification email:', error);
  }
};

// Send notification to client requesting contract document upload
const sendContractUploadRequestNotification = async (clientData, crewData, requestId) => {
  try {
    console.log('[CONTRACT UPLOAD NOTIFICATION] Starting notification creation...');
    console.log('[CONTRACT UPLOAD NOTIFICATION] Client Data:', {
      clientId: clientData._id,
      companyName: clientData.companyName,
      email: clientData.email
    });
    console.log('[CONTRACT UPLOAD NOTIFICATION] Crew Data:', {
      crewId: crewData._id,
      fullName: crewData.fullName,
      rank: crewData.rank
    });

    // Create in-app notification for client
    try {
      const notificationData = {
        recipientType: 'client',
        recipientId: clientData._id,
        recipientModel: 'Client',
        type: 'contract_upload_request',
        title: 'Contract Document & Flight Booking Upload Required',
        message: `⚠️ ACTION REQUIRED: Please upload the contract document and flight booking request for ${crewData.fullName} (${crewData.rank}) to proceed with vessel assignment.`,
        relatedId: requestId || crewData._id,
        relatedType: 'request',
        priority: 'high',
        actionUrl: `/client/portal?tab=shortlisted&fromNotification=contract_upload&crewId=${crewData._id}&requestId=${requestId || crewData._id}`,
        metadata: {
          crewId: crewData._id.toString(),
          crewName: crewData.fullName,
          requestId: requestId ? requestId.toString() : null
        }
      };

      console.log('[CONTRACT UPLOAD NOTIFICATION] Notification data:', notificationData);

      const notification = await createNotification(notificationData);
      console.log('[CONTRACT UPLOAD NOTIFICATION] In-app notification created successfully:', notification._id);
    } catch (notificationError) {
      console.error('[CONTRACT UPLOAD NOTIFICATION] Error creating in-app notification:', notificationError);
      console.error('[CONTRACT UPLOAD NOTIFICATION] Error stack:', notificationError.stack);
    }

    const mailOptions = {
      from: getNoReplyEmail(),
      to: clientData.email,
      replyTo: process.env.ADMIN_EMAIL || 'admin@charterfleetmarine.com.au',
      subject: `Contract Document Upload Required - ${crewData.fullName}`,
      html: `
        <h2>⚠️ Contract Document & Flight Booking Upload Required</h2>
        <p>Dear ${clientData.contactPerson},</p>
        <p style="color: #DC2626; font-weight: bold; font-size: 16px;">ACTION REQUIRED: Please upload the contract document and flight booking request for the following crew member to proceed with vessel assignment:</p>
        <ul>
          <li><strong>Crew Member:</strong> ${crewData.fullName}</li>
          <li><strong>Rank:</strong> ${crewData.rank}</li>
          <li><strong>Nationality:</strong> ${crewData.nationality || 'N/A'}</li>
        </ul>
        <p style="background-color: #FEF2F2; border-left: 4px solid #DC2626; padding: 12px; margin: 15px 0;"><strong>⚠️ Required Actions:</strong></p>
        <ol style="margin-left: 20px;">
          <li>Upload the contract document for this crew member</li>
          <li>Submit the flight booking request</li>
        </ol>
        <p><strong>Action Required:</strong> Please log in to your client portal and upload the contract document and flight booking request for this crew member. Once uploaded, you will be able to assign them to a vessel.</p>
        <p><a href="${process.env.CLIENT_PORTAL_URL || 'http://localhost:3000'}/client/portal?tab=shortlisted" style="background-color: #4F46E5; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px; display: inline-block; margin-top: 10px;">Upload Contract Document</a></p>
        <p>Best regards,<br>CFM Group Team</p>
      `
    };

    await getTransporter().sendMail(mailOptions);
    console.log('Contract upload request notification email sent successfully');
  } catch (error) {
    console.error('Error sending contract upload request notification:', error);
  }
};

// Send notification to client when request is approved/rejected
const sendClientRequestStatusNotification = async (clientData, requestData, status) => {
  try {
    // Validate required data
    if (!clientData || !requestData) {
      console.error('sendClientRequestStatusNotification: Missing clientData or requestData');
      return;
    }

    // Handle client data (could be object or ID)
    const clientId = clientData._id || clientData;
    const clientEmail = clientData.email || '';
    const clientName = clientData.contactPerson || clientData.companyName || 'Client';

    // Handle crew data (could be object, populated object, or ID)
    let crewName = 'Crew Member';
    let crewRank = '';
    let crewId = null;

    if (requestData.crew) {
      if (typeof requestData.crew === 'object') {
        crewName = requestData.crew.fullName || 'Crew Member';
        crewRank = requestData.crew.rank || '';
        crewId = requestData.crew._id || requestData.crew;
      } else {
        crewId = requestData.crew;
      }
    }

    const requestType = requestData.requestType || 'Request';
    const requestId = requestData._id || requestData;

    // Create in-app notification for client
    try {
      await createNotification({
        recipientType: 'client',
        recipientId: clientId,
        recipientModel: 'Client',
        type: 'client_request',
        title: `Request ${status.charAt(0).toUpperCase() + status.slice(1)}`,
        message: `Your ${requestType} request for ${crewName}${crewRank ? ` (${crewRank})` : ''} has been ${status}`,
        relatedId: requestId,
        relatedType: 'request',
        priority: status === 'approved' ? 'high' : 'medium',
        actionUrl: `/client/requests`,
        metadata: {
          requestId: requestId,
          crewId: crewId,
          requestType: requestType,
          status: status
        }
      });
      console.log('In-app notification created for client');
    } catch (notificationError) {
      console.error('Error creating in-app notification:', notificationError);
    }

    // Only send email if email is available
    if (clientEmail) {
      const mailOptions = {
        from: getNoReplyEmail(),
        to: clientEmail,
        replyTo: process.env.ADMIN_EMAIL || 'admin@charterfleetmarine.com.au',
        subject: `Request Update - ${requestType}`,
        html: `
          <h2>Request Status Update</h2>
          <p>Dear ${clientName},</p>
          <p>Your request has been ${status}:</p>
          <ul>
            <li><strong>Request Type:</strong> ${requestType}</li>
            <li><strong>Crew Member:</strong> ${crewName}${crewRank ? ` (${crewRank})` : ''}</li>
            <li><strong>Status:</strong> ${status}</li>
            <li><strong>Updated:</strong> ${new Date().toLocaleDateString()}</li>
          </ul>
          ${status === 'approved' ?
            '<p>Please contact us to proceed with the next steps.</p>' :
            '<p>If you have any questions, please don\'t hesitate to contact us.</p>'
          }
          <p>Best regards,<br>CFM Group Team</p>
        `
      };

      await getTransporter().sendMail(mailOptions);
      console.log('Client request status notification email sent successfully');
    } else {
      console.log('Client email not available, skipping email notification');
    }
  } catch (error) {
    console.error('Error sending client request status notification email:', error);
    console.error('Error details:', {
      message: error.message,
      stack: error.stack
    });
  }
};

// Create notification for crew assignment
const notifyCrewAssignment = async (crew, vessel, assignment, client) => {
  try {
    // Get all admins to notify them
    const Admin = require('../models/Admin');
    const admins = await Admin.find({ isActive: true });

    // Notify all admins
    for (const admin of admins) {
      await createNotification({
        recipientType: 'admin',
        recipientId: admin._id,
        recipientModel: 'Admin',
        type: 'crew_assigned',
        title: 'Crew Assigned to Vessel',
        message: `${crew.fullName} (${crew.rank}) has been assigned to ${vessel.name} by ${client.companyName}`,
        relatedId: assignment._id,
        relatedType: 'assignment',
        priority: 'medium',
        actionUrl: `/admin/assignments/${assignment._id}`,
        metadata: {
          crewId: crew._id,
          vesselId: vessel._id,
          clientId: client._id,
          assignmentId: assignment._id
        }
      });
    }

    // Notify Client (the one who assigned)
    await createNotification({
      recipientType: 'client',
      recipientId: client._id,
      recipientModel: 'Client',
      type: 'crew_assigned',
      title: 'Crew Assignment Confirmed',
      message: `${crew.fullName} (${crew.rank}) has been successfully assigned to ${vessel.name}`,
      relatedId: assignment._id,
      relatedType: 'assignment',
      priority: 'medium',
      actionUrl: `/client/assignments`,
      metadata: {
        crewId: crew._id,
        vesselId: vessel._id,
        assignmentId: assignment._id
      }
    });

    // Send email notification to crew member
    try {
      const joiningDate = assignment.joiningDate ? new Date(assignment.joiningDate).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      }) : 'TBD';

      const mailOptions = {
        from: getNoReplyEmail(),
        to: crew.email,
        replyTo: process.env.ADMIN_EMAIL || 'admin@charterfleetmarine.com.au',
        subject: `🎉 Vessel Assignment Confirmation - ${vessel.name}`,
        html: `
          <!DOCTYPE html>
          <html>
          <head>
              <title>Vessel Assignment - CFM Group</title>
              <style>
                  body { font-family: Arial, sans-serif; margin: 0; padding: 20px; background-color: #f8fafc; }
                  .container { max-width: 600px; margin: 0 auto; background: white; border-radius: 10px; box-shadow: 0 4px 6px rgba(0,0,0,0.1); overflow: hidden; }
                  .header { background: linear-gradient(135deg, #10B981, #059669); color: white; padding: 30px; text-align: center; }
                  .header h1 { margin: 0; font-size: 28px; font-weight: bold; }
                  .content { padding: 30px; }
                  .assignment-details { background: #f8fafc; padding: 20px; border-radius: 8px; margin: 20px 0; }
                  .detail-row { display: flex; margin-bottom: 10px; padding: 8px 0; border-bottom: 1px solid #e5e7eb; }
                  .detail-row:last-child { border-bottom: none; }
                  .label { font-weight: bold; color: #374151; width: 140px; flex-shrink: 0; }
                  .value { color: #1f2937; flex: 1; }
                  .highlight { background: #FEF3C7; padding: 15px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #F59E0B; }
                  .footer { background: #f3f4f6; padding: 20px; text-align: center; color: #6b7280; font-size: 14px; }
              </style>
          </head>
          <body>
              <div class="container">
                  <div class="header">
                      <h1>🚢 CFM Group Maritime Services</h1>
                      <h2>Vessel Assignment Confirmation</h2>
                  </div>
                  <div class="content">
                      <p style="color: #374151; font-size: 16px; line-height: 1.6;">
                          Dear <strong>${crew.fullName}</strong>,
                      </p>
                      <p style="color: #374151; font-size: 16px; line-height: 1.6;">
                          We are pleased to inform you that you have been assigned to a vessel. Please find the assignment details below:
                      </p>
                      
                      <div class="assignment-details">
                          <h3 style="margin-top: 0; color: #1f2937;">📋 Assignment Information</h3>
                          <div class="detail-row">
                              <span class="label">Vessel Name:</span>
                              <span class="value"><strong>${vessel.name}</strong></span>
                          </div>
                          ${vessel.vesselId ? `
                          <div class="detail-row">
                              <span class="label">Vessel ID:</span>
                              <span class="value">${vessel.vesselId}</span>
                          </div>
                          ` : ''}
                          ${vessel.imo ? `
                          <div class="detail-row">
                              <span class="label">IMO Number:</span>
                              <span class="value">${vessel.imo}</span>
                          </div>
                          ` : ''}
                          <div class="detail-row">
                              <span class="label">Joining Date:</span>
                              <span class="value"><strong>${joiningDate}</strong></span>
                          </div>
                          ${assignment.joiningPort ? `
                          <div class="detail-row">
                              <span class="label">Joining Port:</span>
                              <span class="value">${assignment.joiningPort}</span>
                          </div>
                          ` : ''}
                          ${assignment.joiningLocation ? `
                          <div class="detail-row">
                              <span class="label">Location:</span>
                              <span class="value">${assignment.joiningLocation}</span>
                          </div>
                          ` : ''}
                          ${assignment.joiningTime ? `
                          <div class="detail-row">
                              <span class="label">Joining Time:</span>
                              <span class="value">${assignment.joiningTime}</span>
                          </div>
                          ` : ''}
                          <div class="detail-row">
                              <span class="label">Client Company:</span>
                              <span class="value">${client.companyName}</span>
                          </div>
                          <div class="detail-row">
                              <span class="label">Your Rank:</span>
                              <span class="value">${crew.rank}</span>
                          </div>
                      </div>
                      
                      ${assignment.joiningNotes ? `
                      <div class="highlight">
                          <strong>📝 Additional Notes:</strong>
                          <p style="margin: 10px 0 0 0; color: #1f2937;">${assignment.joiningNotes}</p>
                      </div>
                      ` : ''}
                      
                      <p style="color: #374151; font-size: 16px; line-height: 1.6;">
                          <strong>⚠️ Important:</strong> Please ensure you have all required documents ready and arrive at the specified location on time. If you have any questions or concerns, please contact us immediately.
                      </p>
                      
                      <p style="color: #374151; font-size: 16px; line-height: 1.6;">
                          We wish you a safe and successful assignment!
                      </p>
                  </div>
                  <div class="footer">
                      <p><strong>CFM Group Maritime Services</strong></p>
                      <p>Professional Crew Management Solutions</p>
                      <p>Email: ${process.env.EMAIL_USER || 'info@captaincary.com'}</p>
                      <p>Generated on: ${new Date().toLocaleString()}</p>
                  </div>
              </div>
          </body>
          </html>
        `
      };

      await getTransporter().sendMail(mailOptions);
      console.log(`Crew assignment email sent successfully to ${crew.email}`);
    } catch (emailError) {
      console.error('Error sending crew assignment email:', emailError);
      // Don't fail the entire notification if email fails
    }

  } catch (error) {
    console.error('Error creating crew assignment notifications:', error);
  }
};

// Create notification for crew swap
const notifyCrewSwap = async (crew, oldVessel, newVessel, assignment, client) => {
  try {
    // Get all admins to notify them
    const Admin = require('../models/Admin');
    const admins = await Admin.find({ isActive: true });

    // Notify all admins
    for (const admin of admins) {
      await createNotification({
        recipientType: 'admin',
        recipientId: admin._id,
        recipientModel: 'Admin',
        type: 'crew_swapped',
        title: 'Crew Swapped Between Vessels',
        message: `${crew.fullName} (${crew.rank}) has been swapped from ${oldVessel.name} to ${newVessel.name} by ${client.companyName}`,
        relatedId: assignment._id,
        relatedType: 'assignment',
        priority: 'medium',
        actionUrl: `/admin/assignments/${assignment._id}`,
        metadata: {
          crewId: crew._id,
          oldVesselId: oldVessel._id,
          newVesselId: newVessel._id,
          clientId: client._id,
          assignmentId: assignment._id
        }
      });
    }

    // Notify Client
    await createNotification({
      recipientType: 'client',
      recipientId: client._id,
      recipientModel: 'Client',
      type: 'crew_swapped',
      title: 'Crew Swap Confirmed',
      message: `${crew.fullName} (${crew.rank}) has been successfully swapped from ${oldVessel.name} to ${newVessel.name}`,
      relatedId: assignment._id,
      relatedType: 'assignment',
      priority: 'medium',
      actionUrl: `/client/assignments`,
      metadata: {
        crewId: crew._id,
        oldVesselId: oldVessel._id,
        newVesselId: newVessel._id,
        assignmentId: assignment._id
      }
    });

    // Send email notification to crew member
    try {
      const effectiveDate = assignment.effectiveDate ? new Date(assignment.effectiveDate).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      }) : new Date().toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      });

      const mailOptions = {
        from: getNoReplyEmail(),
        to: crew.email,
        replyTo: process.env.ADMIN_EMAIL || 'admin@charterfleetmarine.com.au',
        subject: `🔄 Vessel Transfer Notification - ${newVessel.name}`,
        html: `
          <!DOCTYPE html>
          <html>
          <head>
              <title>Vessel Transfer - CFM Group</title>
              <style>
                  body { font-family: Arial, sans-serif; margin: 0; padding: 20px; background-color: #f8fafc; }
                  .container { max-width: 600px; margin: 0 auto; background: white; border-radius: 10px; box-shadow: 0 4px 6px rgba(0,0,0,0.1); overflow: hidden; }
                  .header { background: linear-gradient(135deg, #F59E0B, #D97706); color: white; padding: 30px; text-align: center; }
                  .header h1 { margin: 0; font-size: 28px; font-weight: bold; }
                  .content { padding: 30px; }
                  .swap-details { background: #f8fafc; padding: 20px; border-radius: 8px; margin: 20px 0; }
                  .detail-row { display: flex; margin-bottom: 10px; padding: 8px 0; border-bottom: 1px solid #e5e7eb; }
                  .detail-row:last-child { border-bottom: none; }
                  .label { font-weight: bold; color: #374151; width: 140px; flex-shrink: 0; }
                  .value { color: #1f2937; flex: 1; }
                  .vessel-box { background: white; padding: 15px; border-radius: 8px; margin: 10px 0; border-left: 4px solid #3B82F6; }
                  .old-vessel { border-left-color: #EF4444; }
                  .new-vessel { border-left-color: #10B981; }
                  .highlight { background: #FEF3C7; padding: 15px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #F59E0B; }
                  .footer { background: #f3f4f6; padding: 20px; text-align: center; color: #6b7280; font-size: 14px; }
              </style>
          </head>
          <body>
              <div class="container">
                  <div class="header">
                      <h1>🚢 CFM Group Maritime Services</h1>
                      <h2>Vessel Transfer Notification</h2>
                  </div>
                  <div class="content">
                      <p style="color: #374151; font-size: 16px; line-height: 1.6;">
                          Dear <strong>${crew.fullName}</strong>,
                      </p>
                      <p style="color: #374151; font-size: 16px; line-height: 1.6;">
                          This is to inform you that your vessel assignment has been updated. You have been transferred to a new vessel as per operational requirements.
                      </p>
                      
                      <div class="swap-details">
                          <h3 style="margin-top: 0; color: #1f2937;">🔄 Transfer Details</h3>
                          
                          <div class="vessel-box old-vessel">
                              <strong style="color: #EF4444;">⬅️ Previous Vessel:</strong>
                              <div style="margin-top: 8px;">
                                  <div class="detail-row">
                                      <span class="label">Vessel Name:</span>
                                      <span class="value">${oldVessel.name}</span>
                                  </div>
                                  ${oldVessel.vesselId ? `
                                  <div class="detail-row">
                                      <span class="label">Vessel ID:</span>
                                      <span class="value">${oldVessel.vesselId}</span>
                                  </div>
                                  ` : ''}
                              </div>
                          </div>
                          
                          <div style="text-align: center; margin: 15px 0; font-size: 24px; color: #6B7280;">⬇️</div>
                          
                          <div class="vessel-box new-vessel">
                              <strong style="color: #10B981;">➡️ New Vessel:</strong>
                              <div style="margin-top: 8px;">
                                  <div class="detail-row">
                                      <span class="label">Vessel Name:</span>
                                      <span class="value"><strong>${newVessel.name}</strong></span>
                                  </div>
                                  ${newVessel.vesselId ? `
                                  <div class="detail-row">
                                      <span class="label">Vessel ID:</span>
                                      <span class="value">${newVessel.vesselId}</span>
                                  </div>
                                  ` : ''}
                                  ${newVessel.imo ? `
                                  <div class="detail-row">
                                      <span class="label">IMO Number:</span>
                                      <span class="value">${newVessel.imo}</span>
                                  </div>
                                  ` : ''}
                              </div>
                          </div>
                          
                          <div class="detail-row" style="margin-top: 15px;">
                              <span class="label">Effective Date:</span>
                              <span class="value"><strong>${effectiveDate}</strong></span>
                          </div>
                          <div class="detail-row">
                              <span class="label">Client Company:</span>
                              <span class="value">${client.companyName}</span>
                          </div>
                          <div class="detail-row">
                              <span class="label">Your Rank:</span>
                              <span class="value">${crew.rank}</span>
                          </div>
                      </div>
                      
                      ${assignment.swapReason ? `
                      <div class="highlight">
                          <strong>📝 Transfer Reason:</strong>
                          <p style="margin: 10px 0 0 0; color: #1f2937;">${assignment.swapReason}</p>
                      </div>
                      ` : ''}
                      
                      <p style="color: #374151; font-size: 16px; line-height: 1.6;">
                          <strong>⚠️ Important:</strong> Please ensure a smooth transition from your current vessel to the new assignment. If you have any questions or concerns about this transfer, please contact us immediately.
                      </p>
                      
                      <p style="color: #374151; font-size: 16px; line-height: 1.6;">
                          We wish you continued success in your new assignment!
                      </p>
                  </div>
                  <div class="footer">
                      <p><strong>CFM Group Maritime Services</strong></p>
                      <p>Professional Crew Management Solutions</p>
                      <p>Email: ${process.env.EMAIL_USER || 'info@captaincary.com'}</p>
                      <p>Generated on: ${new Date().toLocaleString()}</p>
                  </div>
              </div>
          </body>
          </html>
        `
      };

      await getTransporter().sendMail(mailOptions);
      console.log(`Crew swap email sent successfully to ${crew.email}`);
    } catch (emailError) {
      console.error('Error sending crew swap email:', emailError);
      // Don't fail the entire notification if email fails
    }

  } catch (error) {
    console.error('Error creating crew swap notifications:', error);
  }
};

// --- MOMS & PMS Notifications ---

const sendOverdueWorkOrderNotification = async (workOrder) => {
  try {
    const Vessel = require('../models/Vessel');
    const Admin = require('../models/Admin');
    const vessel = await Vessel.findById(workOrder.vessel).populate('client');

    const title = `⚠️ OVERDUE: Work Order ${workOrder.workOrderId}`;
    const message = `The work order "${workOrder.title}" for vessel ${vessel.name} is now OVERDUE (Due: ${new Date(workOrder.dueDate).toLocaleDateString()}).`;

    // 1. Create In-App Notification for Admins
    const admins = await Admin.find({ isActive: true });
    for (const admin of admins) {
      await createNotification({
        recipientType: 'admin',
        recipientId: admin._id,
        recipientModel: 'Admin',
        type: 'maintenance_alert',
        title,
        message,
        priority: 'high',
        actionUrl: `/admin/vessels/${vessel._id}/maintenance`
      });
    }

    // 2. Email Notification to Client/Fleet Manager
    if (vessel.client && vessel.client.email) {
      const mailOptions = {
        from: getNoReplyEmail(),
        to: vessel.client.email,
        subject: title,
        html: `
          <div style="font-family: Arial, sans-serif; padding: 20px;">
            <h2 style="color: #dc2626;">Maintenance Alert: Overdue Job</h2>
            <p>${message}</p>
            <div style="background: #fef2f2; padding: 15px; border-radius: 8px; border: 1px solid #fee2e2;">
              <p><strong>Vessel:</strong> ${vessel.name}</p>
              <p><strong>Job:</strong> ${workOrder.title}</p>
              <p><strong>Priority:</strong> ${workOrder.priority}</p>
              <p><strong>Original Due Date:</strong> ${new Date(workOrder.dueDate).toLocaleDateString()}</p>
            </div>
            <p>Please check the maintenance portal for details.</p>
          </div>
        `
      };
      await getTransporter().sendMail(mailOptions);
    }
  } catch (error) {
    console.error('Error sending overdue WO notification:', error);
  }
};

const sendExpiringCertificateNotification = async (cert, daysRemaining) => {
  try {
    const Vessel = require('../models/Vessel');
    const Admin = require('../models/Admin');
    const vessel = await Vessel.findById(cert.vessel).populate('client');

    const certTitle = cert.title || cert.name;
    const title = `📜 COMPLIANCE: ${certTitle} Expiring in ${daysRemaining} Days`;
    const message = `The certificate "${certTitle}" for vessel ${vessel.name} will expire on ${new Date(cert.expiryDate).toLocaleDateString()}.`;

    // 1. Create In-App Notification for Admins
    const admins = await Admin.find({ isActive: true });
    for (const admin of admins) {
      await createNotification({
        recipientType: 'admin',
        recipientId: admin._id,
        recipientModel: 'Admin',
        type: 'compliance_alert',
        title,
        message,
        priority: daysRemaining <= 7 ? 'high' : 'medium',
        actionUrl: `/admin/vessels/${vessel._id}/compliance`
      });
    }

    // 2. Email Notification to Client/Fleet Manager
    if (vessel.client && vessel.client.email) {
      const mailOptions = {
        from: getNoReplyEmail(),
        to: vessel.client.email,
        subject: title,
        html: `
          <div style="font-family: Arial, sans-serif; padding: 20px;">
            <h2 style="color: ${daysRemaining <= 7 ? '#dc2626' : '#ea580c'};">Compliance Alert: Certificate Expiry</h2>
            <p>${message}</p>
            <div style="background: #f9fafb; padding: 15px; border-radius: 8px; border: 1px solid #e5e7eb;">
              <p><strong>Vessel:</strong> ${vessel.name}</p>
              <p><strong>Certificate:</strong> ${cert.title || cert.name}</p>
              <p><strong>Expiry Date:</strong> ${new Date(cert.expiryDate).toLocaleDateString()}</p>
              <p><strong>Days Remaining:</strong> ${daysRemaining}</p>
            </div>
          </div>
        `
      };
      await getTransporter().sendMail(mailOptions);
    }
  } catch (error) {
    console.error('Error sending expiring cert notification:', error);
  }
};

const sendProductPreviewPasswordEmail = async ({ to, password, expiresAt, note = '', sentByName = 'DexCentral Admin' }) => {
  const recipient = String(to || '').trim();
  if (!recipient) {
    throw new Error('Recipient email is required');
  }

  const expiryLabel = expiresAt
    ? new Date(expiresAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    : 'in 24 hours';

  const html = `
    <div style="font-family: Arial, sans-serif; color: #0f172a; line-height: 1.6;">
      <h2 style="margin: 0 0 12px;">DexCentral Product Preview Access</h2>
      <p>${sentByName} shared the current Product Preview password with you.</p>
      <div style="margin: 20px 0; padding: 16px 18px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 10px;">
        <p style="margin: 0 0 6px; font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: #64748b;">Access Password</p>
        <p style="margin: 0; font-size: 28px; font-weight: 700; letter-spacing: 0.18em;">${password}</p>
      </div>
      <p>This password resets automatically every 24 hours. Current password expires: <strong>${expiryLabel}</strong>.</p>
      ${note ? `<p><strong>Note:</strong> ${note}</p>` : ''}
      <p style="margin-top: 24px; color: #64748b; font-size: 13px;">Use this password on the DexCentral landing page under Product Preview.</p>
    </div>
  `;

  await getTransporter().sendMail({
    from: getNoReplyEmail(),
    to: recipient,
    subject: 'DexCentral Product Preview Password',
    html,
  });

  return { ok: true };
};

const sendProductPreviewRankAccessEmail = async ({
  to,
  fullName = '',
  rank,
  accessCode,
  expiresAt,
  sentByName = 'DexCentral Admin',
}) => {
  const recipient = String(to || '').trim();
  if (!recipient || !rank || !accessCode) {
    throw new Error('Recipient, rank, and access code are required');
  }

  const expiryLabel = expiresAt
    ? new Date(expiresAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    : 'in 7 days';

  const greeting = fullName ? `Hi ${fullName},` : 'Hello,';

  const html = `
    <div style="font-family: Arial, sans-serif; color: #0f172a; line-height: 1.6;">
      <h2 style="margin: 0 0 12px;">Your DexCentral Product Preview Access</h2>
      <p>${greeting}</p>
      <p>${sentByName} approved your request to explore the <strong>${rank}</strong> product preview on DexCentral.</p>
      <div style="margin: 20px 0; padding: 16px 18px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 10px;">
        <p style="margin: 0 0 6px; font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: #64748b;">${rank} Access Code</p>
        <p style="margin: 0; font-size: 28px; font-weight: 700; letter-spacing: 0.18em;">${accessCode}</p>
      </div>
      <p><strong>Important:</strong> This code opens only the <strong>${rank}</strong> preview. It will not unlock other restricted role previews.</p>
      <p>Code expires: <strong>${expiryLabel}</strong>.</p>
      <p style="margin-top: 24px; color: #64748b; font-size: 13px;">On the DexCentral website, open Product Preview, select <strong>${rank}</strong>, and enter this code.</p>
    </div>
  `;

  await getTransporter().sendMail({
    from: getNoReplyEmail(),
    to: recipient,
    subject: `DexCentral Preview Access — ${rank}`,
    html,
  });

  return { ok: true };
};

const sendProductPreviewAccessRequestNotification = async (request) => {
  const {
    fullName,
    positionRank,
    company,
    country,
    workEmail,
    requestedRank,
    note,
  } = request || {};

  if (!fullName || !workEmail || !requestedRank) {
    throw new Error('Missing required access request fields');
  }

  if (!process.env.EMAIL_USER || !getEmailPass()) {
    throw new Error('Email configuration is missing');
  }

  const adminRecipient = process.env.ADMIN_EMAIL || process.env.EMAIL_USER;

  await getTransporter().sendMail({
    from: getNoReplyEmail(),
    to: adminRecipient,
    replyTo: workEmail,
    subject: `Product Preview Access Request — ${fullName} (${requestedRank})`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <h2 style="color: #00AADB; margin-bottom: 16px;">New Product Preview Access Request</h2>
        <p style="margin: 0 0 12px 0;">A visitor requested access to a restricted product preview on DexCentral.</p>
        <div style="background-color: #f9fafb; padding: 16px; border-radius: 8px; margin-bottom: 16px; border: 1px solid #e5e7eb;">
          <p style="margin: 0 0 8px 0;"><strong>Name:</strong> ${fullName}</p>
          <p style="margin: 0 0 8px 0;"><strong>Position / Rank:</strong> ${positionRank || '—'}</p>
          <p style="margin: 0 0 8px 0;"><strong>Company:</strong> ${company || '—'}</p>
          <p style="margin: 0 0 8px 0;"><strong>Country:</strong> ${country || '—'}</p>
          <p style="margin: 0 0 8px 0;"><strong>Work Email:</strong> ${workEmail}</p>
          <p style="margin: 0 0 8px 0;"><strong>Requested Preview:</strong> ${requestedRank}</p>
          ${
            note
              ? `<p style="margin: 0;"><strong>Note:</strong> ${String(note).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</p>`
              : ''
          }
        </div>
        <p style="margin: 0; font-size: 12px; color: #6b7280;">Review this lead in the admin Product Preview panel and contact the visitor through their work email.</p>
      </div>
    `,
  });

  return { ok: true };
};

const sendProductPreviewDemoRequestNotification = async (request) => {
  const {
    fullName,
    jobTitle,
    company,
    fleetSize,
    workEmail,
    departments,
    notes,
  } = request || {};

  if (!fullName || !workEmail) {
    throw new Error('Missing required demo request fields');
  }

  if (!process.env.EMAIL_USER || !getEmailPass()) {
    throw new Error('Email configuration is missing');
  }

  const adminRecipient = process.env.ADMIN_EMAIL || process.env.EMAIL_USER;
  const deptList = Array.isArray(departments) && departments.length
    ? departments.join(', ')
    : '—';
  const escapeHtml = (value) =>
    String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br>');

  await getTransporter().sendMail({
    from: getNoReplyEmail(),
    to: adminRecipient,
    replyTo: workEmail,
    subject: `Book Your Demo — ${fullName} (${company || 'DexCentral lead'})`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <h2 style="color: #00AADB; margin-bottom: 16px;">New Book Your Demo Request</h2>
        <p style="margin: 0 0 12px 0;">A visitor submitted the DexCentral landing page demo form.</p>
        <div style="background-color: #f9fafb; padding: 16px; border-radius: 8px; margin-bottom: 16px; border: 1px solid #e5e7eb;">
          <p style="margin: 0 0 8px 0;"><strong>Name:</strong> ${escapeHtml(fullName)}</p>
          <p style="margin: 0 0 8px 0;"><strong>Job Title:</strong> ${escapeHtml(jobTitle || '—')}</p>
          <p style="margin: 0 0 8px 0;"><strong>Company:</strong> ${escapeHtml(company || '—')}</p>
          <p style="margin: 0 0 8px 0;"><strong>Fleet Size:</strong> ${escapeHtml(fleetSize || '—')}</p>
          <p style="margin: 0 0 8px 0;"><strong>Work Email:</strong> ${escapeHtml(workEmail)}</p>
          <p style="margin: 0 0 8px 0;"><strong>Departments:</strong> ${escapeHtml(deptList)}</p>
          ${notes ? `<p style="margin: 0;"><strong>Notes:</strong> ${escapeHtml(notes)}</p>` : ''}
        </div>
        <p style="margin: 0; font-size: 12px; color: #6b7280;">Review this lead in Product Preview → Book Demo in the admin panel.</p>
      </div>
    `,
  });

  return { ok: true };
};

const sendProductPreviewDemoCustomEmail = async ({
  to,
  subject,
  note,
  attachments = [],
  sentByName = 'DexCentral',
}) => {
  const recipient = String(to || '').trim();
  const mailSubject = String(subject || '').trim();
  const bodyText = String(note || '').trim();

  if (!recipient || !mailSubject || !bodyText) {
    throw new Error('Recipient, subject and message are required');
  }

  if (!process.env.EMAIL_USER || !getEmailPass()) {
    throw new Error('Email configuration is missing');
  }

  const escapeHtml = (value) =>
    String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br>');

  const mailAttachments = (Array.isArray(attachments) ? attachments : [])
    .filter((file) => file?.buffer && file?.originalname)
    .map((file) => ({
      filename: file.originalname,
      content: file.buffer,
      contentType: file.mimetype || undefined,
    }));

  await getTransporter().sendMail({
    from: getNoReplyEmail(),
    to: recipient,
    subject: mailSubject,
    text: bodyText,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; padding: 20px; line-height: 1.55; color: #111827;">
        ${escapeHtml(bodyText)}
        <p style="margin: 24px 0 0; font-size: 12px; color: #6b7280;">Sent by ${escapeHtml(sentByName)} via DexCentral.</p>
      </div>
    `,
    attachments: mailAttachments,
  });

  return { ok: true };
};

const sendProductPreviewDemoVisitorEmail = async (request) => {
  const { fullName, workEmail, company } = request || {};

  if (!fullName || !workEmail) {
    throw new Error('Missing required demo request fields');
  }

  if (!process.env.EMAIL_USER || !getEmailPass()) {
    throw new Error('Email configuration is missing');
  }

  const escapeHtml = (value) =>
    String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

  await getTransporter().sendMail({
    from: getNoReplyEmail(),
    to: workEmail,
    subject: 'DexCentral — We received your demo request',
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <h2 style="color: #00AADB; margin-bottom: 16px;">Thank you for contacting DexCentral</h2>
        <p style="margin: 0 0 12px 0;">Hi ${escapeHtml(fullName)},</p>
        <p style="margin: 0 0 12px 0;">
          We received your request to book a DexCentral product demo${company ? ` for <strong>${escapeHtml(company)}</strong>` : ''}.
          A maritime specialist will contact you within one business day.
        </p>
        <p style="margin: 0; font-size: 13px; color: #6b7280;">
          If you did not submit this request, you can ignore this email or reply to let us know.
        </p>
      </div>
    `,
  });

  return { ok: true };
};

module.exports = {
  sendProductPreviewPasswordEmail,
  sendProductPreviewRankAccessEmail,
  sendProductPreviewAccessRequestNotification,
  sendProductPreviewDemoRequestNotification,
  sendProductPreviewDemoCustomEmail,
  sendProductPreviewDemoVisitorEmail,
  sendNewCrewNotification,
  sendClientRequestNotification,
  sendCrewRegistrationConfirmation,
  sendClientCrewStatusNotification,
  sendClientRequestStatusNotification,
  sendContractUploadRequestNotification,
  createNotification,
  notifyCrewAssignment,
  notifyCrewSwap,
  sendContactFormNotification,
  sendConsultationBookingConfirmation,
  sendConsultationBookingAdminNotification,
  sendOverdueWorkOrderNotification,
  sendExpiringCertificateNotification
};
